# 短信验证码与人机验证改动记录

本文记录本次为跨年网站（`2027_Bridge`）接入「阿里云短信认证 + 阿里云验证码 2.0」所做的全部改动，供后续维护和排障参考。**本文不包含任何密钥或真实手机号。**

## 1. 服务与账号侧配置（已完成）

- **短信认证（号码认证服务 PNVS，API 版）**
  - 个人实名账号已开通，按量后付费（约 ¥0.06/条，发送失败不计费，核验免费），未购买套餐包。
  - 系统赠送签名：`恒创联众`
  - 赠送模板：注册 `100001`、重置密码 `100003`、绑定新手机号 `100004`、换绑时验证原绑定手机号（`bind_old`）`100002`（`templateParam` 传 `{"code":"##code##","min":"5"}`，由阿里云生成并校验，支持 `CheckSmsVerifyCode` 闭环）。
  - 参数固定：6 位纯数字（`CodeLength: 6`、`CodeType: 1`）、有效期 300 秒、同方案内重发覆盖旧码（`DuplicatePolicy: 1`）、60 秒重发间隔、`ReturnVerifyCode: false`（绝不把验证码返回到业务接口响应里）。
  - **服务商侧用途隔离（`SchemeName`）**：发码与核验均传同一个 `schemeName`（注册 `bridge-register`、找回 `bridge-reset`、新号绑定 `bridge-bind`、原号验证 `bridge-old`），阿里云侧不同方案内的验证码互相隔离，A 用途的码在 B 用途方案下核验不会 PASS，且 B 用途重发不会覆盖 A 用途的码；同时发码/核验传 `outId = challengeId` 便于对账，记录返回的 `bizId` 作为 `providerMessageId`（注意：官方文档未承诺 `outId` 在核验时做强匹配，用途绑定主要由 `SchemeName` + 应用层 challenge 保证）。
  - **真实阿里云闭环实测已通过（2026-12-30，用生产 `server/sms.js` 直连阿里云，未经过 FC、未改维护模式）**：四个方案+四个模板各发 1 条真实短信全部一次下发成功（同一手机号 10 秒内 4 条均成功，证明不同 `schemeName` 不共享 60 秒频控窗口），返回真实 `bizId` 均被正确解析为 `providerMessageId`。核验结果（9/9 通过）：4 组跨用途核验（`reset`↔`register`、`bind`↔`bind_old`）用 A 方案码去 B 方案核验全部返回 `false`；4 个用途各自用本方案正确码核验全部返回 `true`（且均发生在每个码已有 1–2 次交叉/错码失败之后，证明错码尝试不会作废正确码）；同一码 `PASS` 后立即重验返回 `false`（一次性消费有效）。故意输错码时 `checkSmsCode` 返回 `false`，未误报 503/502。尚未做的是正式开放后的前端 `mode=popup` 弹窗在移动端与桌面端浏览器上的最终 UI 冒烟。
  - 控制台「状态报告接收」两个开关保持关闭，未开启回执推送。

- **阿里云验证码 2.0（按量版）**
  - 按量版已开通：中国内地验证单价 ¥0.005/次，未购买包年包月（包月基础版 ¥199/月未开通）、未购买资源包。
  - 场景：`跨年短信防刷`（Web/H5，无痕验证，二次挑战滑块验证，弹出式 `mode: 'popup'`），仅 1 个场景（前 3 个场景免费额度内）。
  - 收费扩展功能确认保持**关闭**：「自定义策略」（30 元/天）、「安全事件」；场景「加密模式」开关保持关闭。
  - 后端校验接口 endpoint 使用 `captcha.cn-shanghai.aliyuncs.com`（`VerifyIntelligentCaptcha`），与客户端 `region: 'cn'` 对应。

## 2. 后端改动文件

- **`server/sms.js`（新增）**
  - 封装官方 Node SDK：`@alicloud/dypnsapi20170525`（`sendSmsVerifyCode`、`checkSmsVerifyCode`）与 `@alicloud/captcha20230305`（`verifyIntelligentCaptcha`）。
  - 手机号加密存储：AES-256-GCM（密钥由现有 `TOTP_KEY` 派生，域分隔 `bridge-phone-enc-v1`），配带密钥 HMAC-SHA256 `phoneHash` 索引与 `phoneMasked`（如 `153****0000`），数据库和审计日志均不落明文手机号。
  - 人机验证服务端强制验签：检查 `body.code === 'Success'` 且 `body.result.verifyResult === true` 及 `sceneId` 一致；接口异常时**失败关闭（fail closed）**返回 503，绝不放行发码（防止阿里云 SDK 容灾机制或假回调绕过）。
  - 短信发送错误映射：平台频控 `FREQUENCY_FAIL` / `BUSINESS_LIMIT_CONTROL` 映射为 429；其余失败映射为 502，不把内部错误细节暴露给客户端。
  - 验码结果判定：只认 `model.verifyResult === 'PASS'`；阿里返回的 `isv.ValidateFail`（HTTP 400 异常）映射为验证不通过（`false`），不误报 500。
  - 限频规则（基于事务内 `smsLog` 记录计算）：发码同手机号 60 秒 1 条、1 小时 3 条、24 小时 5 条；同 IP（哈希存储）1 小时 15 条、24 小时 40 条；**全站每日硬上限默认 200 条**（可用环境变量 `SMS_DAILY_LIMIT` 调整，按东八区日期划分）。
  - 核验尝试次数改为**按 challenge 在存储事务内原子预占**（上限 `SMS_CHECK_MAX_ATTEMPTS = 5` 次，超过即作废该 challenge 并在事务内直接返回 429，不再调用服务商）；后四位输错单独按 `(nameHash, ipHash)` 记录 `kind:'suffix'`（15 分钟内 10 次限制该组合继续发码，不占用也不锁死短信验证码核验）；公开找回接口另有按真实客户端 IP 哈希的持久化 `guard` 冷却（10 次/分、40 次/15 分）。

- **`server/store.js`（修改）**
  - 顶层状态包含 `smsLog`（`send` / `attempt` / `guard` 安全日志，仅哈希与时间戳、用途、challengeId 等，不含明文手机号）与 `smsChallenges`（发码挑战状态机：`{id, purpose, phoneHash, userId?, sessionHash?, ipHash, createdAt, expiresAt, attempts, consumed, verified, providerMessageId?}`）；每次事务 `completeRuntimeState` 自动修剪过期数据并控制条数上限（`smsLog` 48 小时/5000 条，`smsChallenges` 2000 条），跨 FC 实例依赖现有 MySQL `GET_LOCK` 全局串行事务。
  - 用户记录新增 `phoneBoundAt`、`phoneBindingId`、`phoneHistory`（最近 20 条绑定/换绑/解绑历史：时间、动作、新旧脱敏号码、操作者 ID、IP、challengeId、providerMessageId，均通过格式校验，旧数据自动迁移补全）。
  - `validateV4` / `checkUsers` 校验上述字段格式及**手机号哈希全站唯一性校验**；`AUDIT_EVENTS` 包含 `password_reset_sms`、`phone_bind`、`phone_unbind`；`AUDIT_KEYS` 支持 `oldPhoneMasked`、`newPhoneMasked`、`phoneAction`、`challengeId`、`providerMessageId`。

- **`server.js`（修改）**
  - `MAINTENANCE_MODE` 改为 `process.env.MAINTENANCE_MODE !== 'false'`（**默认仍为开启**，生产环境行为不变；只有显式设环境变量 `MAINTENANCE_MODE=false` 才关闭，供本地测试使用）。
  - 新增路由：
    - `GET /api/auth-config`：公开返回前端需要的 `sceneId`、`prefix` 和 `smsEnabled`（这些本身需在浏览器端使用，不是秘密）。
    - `POST /api/sms/send`：`bind` 与 `bind_old` 强制先登录鉴权（匿名 401，不弹人机验证不发短信）；所有人机验证票据先经 `VerifyIntelligentCaptcha` 服务端验签；再在 MySQL 全局锁事务内原子完成「持久化 IP guard / 邀请码或手机号查重或后四位比对 / 跨实例频控 / 写入预占 `send` 日志与 `smsChallenges` 挑战（旧同用途 challenge 作废）」，随后在**锁外**调用阿里云发码 API；发码失败删除预占日志与挑战退还配额，成功后记账 `providerMessageId` 并写 `securityLog('sms_send','success')`。
    - `POST /api/password/reset`：凭 `challengeId` + 短信码重置密码。核验前先在事务内原子递增该 challenge `attempts`（失败关闭，存储写不进去绝不调用服务商，不再 `.catch(() => {})`），服务商 PASS 后在事务内标记 `verified`（多因子重试无需重复消耗服务商验证码），最终在改密事务里一次性 `consumed` 消费。重置成功更新 scrypt 密码哈希、轮换邀请码、**删除该用户全部登录会话并断开其 SSE**、作废其他未完成 challenge，写审计。
    - `PUT /api/profile/phone`：已登录用户绑定/换绑手机号。必须提供并通过 `currentPassword` 校验；原已绑定手机号时必须额外通过发往**原手机号**的 `bind_old` 短信码（绑定当前 `userId` + 当前会话 `sessionHash`）；已启用 TOTP 时必须通过 `totpCode`（动态码或恢复码，在最终事务内原子消费防重放）。全部通过后在同一事务里更新手机号与 `phoneHistory`、**注销该用户除当前会话外的其他全部会话**、作废其他未完成 challenge 并写含新旧脱敏号/IP/会话摘要/challengeId/providerMessageId 的 `phone_bind` 审计。
    - `DELETE /api/admin/users/phone`：管理员凭 `{userId, confirmName}` 清除某账号手机号绑定（号码丢失/回收/被恶意换绑后的恢复入口），立即作废相关未完成短信挑战并写 `phone_unbind` 审计。
  - `POST /api/register`：在原参数基础上新增必填 `phone`（11 位大陆手机号）和 `smsCode`（6 位数字），先核验阿里短信码通过且手机号未被其他账号绑定后才创建用户；事务内二次查重防止并发抢注同一手机号。
  - `sessionPayload` 新增返回当前用户自身的脱敏手机号 `phoneMasked`（不返回密文或哈希），所有对外用户序列化仍为显式白名单字段，不会泄露 `phoneEnc`、`salt` 等字段。
  - 静态页 `SECURITY_HEADERS` 的 CSP 同步放行阿里云验证码官方域名。

- **`scripts/deploy-fc.js`（修改）**
  - `environmentVariables` 合并顺序改为：先展开**线上函数已有的全部环境变量** `existing?.environmentVariables`（保证以后任何人执行 `npm run deploy:fc` 时，非默认列表里的变量不会被抹掉），再展开脚本默认标准变量，最后合并本机 `~/.bridge-sms-secrets.json` 中以 `SMS_` / `CAPTCHA_` 开头的配置项。
  - 本机 `~/.bridge-sms-secrets.json`（权限 0600）保存了短信/验证码运行所需的 AK 与参数；该文件**不在仓库目录内，不会被提交到 git**。

## 3. 前端改动文件

- **`src/auth/smsVerify.js`（新增）**
  - 按官方要求**动态引入**官方脚本 `https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js`（不打包到本地），先设 `window.AliyunCaptchaConfig = { region: 'cn', prefix }`。
  - 使用 `initAliyunCaptcha`（`mode: 'popup'`）和 `startTracelessVerification()` 唤起无痕验证；提前预加载实例确保初始化与验证间隔 >2s；每个验证周期完成后重新初始化干净实例。
  - 事件语义按官方说明处理：`fail` 为单次尝试未通过（SDK 自动刷新供用户继续滑），**不提前结束整个流程**；只有 `success`、`onClose('userDismiss')`（用户主动取消）、`onError`（技术故障）或 90 秒超时才结算回调。
  - 导出共享的 60 秒重发倒计时 `createSmsCooldown`。

- **`src/auth/login.js` / `login.css`（修改）**
  - 注册表单新增「手机号」和「短信验证码 + 获取验证码」字段，提交时先经人机验证发码、再在注册时提交 `phone` + `smsCode`。
  - 找回登录信息页：**保留并默认展示「联系管理员 QQ 3550558896（免费）」二维码卡片并标注为优先推荐**；下方提供可折叠的「手机号短信自助找回（消耗短信）」次入口，仅对已绑定手机号的账号开放。
  - **找回密码防探测规则（已按安全审计加固）**：用户须先输入用户名和「手机号后四位」（页面提示 `请填写手机号后四位：`），前端先检查格式通过后才唤起人机验证；后端先验人机验证票据，再在事务里解密手机号用 `timingSafeEqual` 常量时间比对后四位。**页面全程不显示手机号任何一位数字**（`reset` 发码响应不返回 `maskedPhone`）。为防账号枚举与拒绝服务：账号不存在、未绑定手机号、后四位错误在发码接口**统一返回 403 `RESET_SEND_UNAVAILABLE`**（不返回手机号重发冷却状态差异）；找回提交接口对账号不存在/未绑定/挑战无效/验证码错误**统一返回 403 `RESET_VERIFY_FAILED`**。前端保存发码返回的 `challengeId` 并在提交时带上。
  - 对桌面和小高度屏幕调整了注册面板纵向位置与紧凑行距，避免字段过多遮挡大标题或超出视口；移动端沿用原生可滚动面板布局。

- **`src/auth/profile.js` / `profile.css`（修改）**
  - 个人中心第 6 个页签「绑定手机」：展示当前脱敏绑定号码；首次绑定需新手机号验证码 + 当前密码；换绑额外展示「获取原手机号验证码」与原手机验证码字段；启用 TOTP 的账号展示动态码/恢复码字段。提交携带 `challengeId`、`oldChallengeId`、`currentPassword` 等，成功后本地清理 challenge 状态并提示其他登录会话已退出。另修复了倒计时组件 `createSmsCooldown` 倒计时结束未重置 `disabled = false` 的小问题（`src/auth/smsVerify.js`）。

- **`src/auth/admin.js`（修改）**
  - 成员列表展示脱敏手机号 `phoneMasked` 与绑定时间 `phoneBoundAt`；已绑定手机的成员卡片提供「解绑手机」按钮（需输入完整用户名二次确认）；操作记录页支持 `password_reset_sms`、`phone_bind`、`phone_unbind` 中文标签及新旧脱敏手机号、挑战 ID、服务商消息 ID 展示。

- **`src/auth/session.js`、`src/main.js`（修改）**
  - 会话数据模型补 `phoneMasked`；新增 `getAuthConfig`、`sendSmsCode`、`resetPasswordBySms`、`updatePhone` 请求方法并接入 `createAuthUI` 回调。

- **`vite.config.js` 与 `server.js` CSP（修改）**
  - 精准放行阿里云验证码官方域名：
    - `script-src` 增加 `https://o.alicdn.com https://g.alicdn.com https://x.alicdn.com`（未开启 `'unsafe-inline'`）。
    - `img-src` / `font-src` 增加验证码素材与字体域名及 `static-captcha.aliyuncs.com`。
    - `connect-src` 增加 `https://*.captcha-open.aliyuncs.com`、`https://*.captcha-open-b.aliyuncs.com` 及官方设备风控域名（`cloudauth-device.aliyuncs.com`、`cn-shanghai.device.saf.aliyuncs.com` 等）。

## 4. 环境变量清单（FC `bridge-post-2027`）

| 变量 | 说明 |
| --- | --- |
| `SMS_ALIYUN_AK_ID` / `SMS_ALIYUN_AK_SECRET` | 调短信认证与验证码 2.0 的 RAM AK（当前复用具备权限的 RAM 子账号，仅存在 FC 环境变量中，不进前端/仓库） |
| `CAPTCHA_SCENE_ID` | 场景 ID（非秘密） |
| `CAPTCHA_PREFIX` | 前端身份标（非秘密） |
| `SMS_SIGN_NAME` | 短信签名（默认 `恒创联众`） |
| `SMS_TEMPLATE_REGISTER` / `SMS_TEMPLATE_RESET` / `SMS_TEMPLATE_BIND` | 赠送模板编号（默认 `100001` / `100003` / `100004`） |
| `SMS_TEMPLATE_BIND_OLD` | 换绑时验证原手机号模板编号（默认 `100002`） |
| `SMS_DAILY_LIMIT` | 全站每日短信硬上限（默认 `200`） |
| `SMS_DAILY_NON_RESET_LIMIT` | 非找回类（注册+绑定+验原号）每日合并额度池上限（默认 `80`，因此至少 `200-80=120` 条/天预留给密码找回 `reset` 不被成员邀请码刷光） |
| `SMS_DAILY_INVITER_LIMIT` | 同一邀请码（邀请人）每日可触发的 `register` 发码上限（默认 `10`，防止一个未使用邀请码给大量不同手机号刷注册短信） |
| `SMS_DAILY_USER_BIND_LIMIT` | 同一登录账号每日 `bind`+`bind_old` 发码合并上限（默认 `10`） |

## 5. 运维与注意事项

- **维护模式**：上线此功能时网站仍处于安全维护模式（`MAINTENANCE_MODE` 默认 `true`，前端根 `index.html` 仍是维护静态页），普通访客看不到注册/找回界面。正式开放前需由管理员明确决定把 `MAINTENANCE_MODE` 关闭并恢复原前端 `index.html`（维护前版本见 git 历史）。
- **成本兜底**：即使人机验证被高级打码或真人手动通过，攻击者没有目标手机也无法通过短信核验；同时受同手机号/同 IP 限频与全站每日硬上限保护，极端情况下一天短信费用封顶约 `SMS_DAILY_LIMIT × 0.06` 元。可在阿里云费用中心设置预算告警进一步兜底。
- **会话与验证码失效语义**：换绑手机号成功后**注销该账号除当前会话外的所有其他登录会话**并断开对应 SSE；重置密码成功后**注销全部登录会话**并断开 SSE。同一手机号同一用途重发短信会作废旧的服务端 challenge 并覆盖服务商侧旧验证码；解绑手机号会使相关未完成的短信验证 challenge 全部失效。

## 6. 安全审计整改补充记录（在 `fce692d` 之后）

针对外部安全审计提出的 6 项问题，已逐项修复并做了 17 组本地隔离端到端回归测试（使用本地临时文件存储与本地 mock 阿里云上游，不发真实短信、不碰线上数据库、不关闭线上维护模式）：

1. **换绑手机号接管链（高危）**
   - 换绑必须校验当前密码 + 原手机号短信码（`bind_old`，发往服务端解密的本人当前绑定手机号）+ TOTP 动态码/恢复码（若启用）。
   - `purpose: 'bind'`、`'bind_old'` 发码必须先登录（Bearer token）；`bind`/`bind_old` challenge 同时绑定 `userId` 与当前会话 `sessionHash`，跨用户、跨会话或换 token 后均不可使用。
   - 换绑成功后注销除当前会话外的其他所有会话（`stolenToken` 随即 401）。
   - 管理员后台新增「解绑手机」按钮与 `DELETE /api/admin/users/phone` 接口（需输入完整用户名确认），解绑即作废相关未完成 challenge。

2. **FC 下真实客户端 IP（已在生产 FC 实测确认）**
   - 临时探针实测结果（探针已移除）：FC 自定义运行时中 `req.socket.remoteAddress` 是内网网关地址（实测为 `21.0.0.1`）；客户端发送 `X-Forwarded-For: 203.0.113.99` 时，FC 网关转发为 `203.0.113.99, 101.65.77.66`（**真实访客 IP 在最右一项**）；`X-Real-IP` 与 `X-Client-IP` 会原样透传客户端伪造值，**不可信**。
   - 修复：`clientIp(req)` 在 `TRUST_PROXY=1`（FC 环境变量已配置）时解析 `X-Forwarded-For` 各段、用 `node:net` 的 `isIP` 校验并取**最右一个合法 IP**，缺失时回退 `socket.remoteAddress`。不采信 `X-Real-IP`。
   - 连带修复：TCP `server.on('connection')` 的单 IP 连接数上限（50）在 `TRUST_PROXY=1` 时不再按网关共享 IP 误限全站，只保留全局连接上限。
   - 注意：本地或不经可信代理直连部署时必须保持 `TRUST_PROXY` 未设置（此时忽略 XFF，直接用 socket IP）。

3. **验证码错误次数并发绕过与存储错误吞掉**
   - 移除了旧的「先读 `store.state` 预检 + 事后异步 push + `.catch(() => {})`」逻辑。
   - 现在在单次 `store.mutate`（MySQL `GET_LOCK` 跨实例全局锁内）里完成「查 challenge → 检查 `attempts` 阈值 → 递增 `attempts` 并写 `attempt` 日志」并**先持久化提交**，提交成功后才在锁外调用阿里云 `CheckSmsVerifyCode`；提交失败直接返回 5xx 且绝不调用服务商（fail-closed）。10 路并发错码测试实测恰好只有 5 次进入服务商调用、其余返回 429。
   - 服务商核验抛错/超时返回 503 失败关闭；`FREQUENCY_FAIL` 等核验限频映射为 429。

4. **账号/手机号枚举与找回 DoS**
   - 错误码、HTTP 状态与文案全面统一（发码统一 403 `RESET_SEND_UNAVAILABLE`；重置统一 403 `RESET_VERIFY_FAILED`）。手机号 60 秒重发限频检查放在后四位校验通过之后，避免「冷却中的真实手机号 429、错误后四位 403」差异泄露。重置密码响应不含任何手机号数字。
   - 未持有有效 `challengeId` 的随机猜测不会触碰任何 challenge 的 `attempts` 也不会调用服务商；后四位输错计数键为 `(nameHash, ipHash)` 而非手机号全局锁，因此攻击者无法从其他 IP 锁死受害者本人发码，也无法锁死已发出的短信验证码核验；另有持久化 IP `guard`（10 次/分、40 次/15 分）与内存指数退避（`authLimiter.failure`）兜底。

5. **审计与手机号历史补齐**
   - 新增用户 `phoneBoundAt`、`phoneBindingId`、`phoneHistory[]`；`smsLog` 发送记录补 `purpose`、`userId`、`sessionHash`、`challengeId`、`providerMessageId`；成功发码补 `securityLog('sms_send','success')`；审计事件含 `oldPhoneMasked`、`newPhoneMasked`、`phoneAction`、`ip`、`sessionHash`、`challengeId`、`providerMessageId`；管理后台成员列表显示脱敏手机号与绑定时间。明文手机号从不写入审计或 `smsLog`。

6. **验证码 `purpose` 绑定**
   - 服务商层用不同 `SchemeName` 隔离四种用途（防跨用途重发互相覆盖与跨用途验码）；应用层用 `smsChallenges` 记录绑定 `purpose`/`phoneHash`/`userId`/`sessionHash`/有效期，核验 PASS 只置 `verified`，最终业务事务内一次性置 `consumed`（并发重复提交同一 challenge 只有一个能消费成功）。

## 7. 仍需人工/上线前处理的残余事项

- **RAM 最小权限拆分（需主账号在控制台操作）**：当前短信认证与验证码 2.0 共用同一组 RAM 子账号 AK，且该子账号没有 `ram:CreateUser`/`ram:AttachPolicyToUser` 权限，无法用现有 API 自动拆分。建议主账号登录 RAM 控制台分别建两个子用户：一个仅授权 `dypns:SendSmsVerifyCode`、`dypns:CheckSmsVerifyCode`，另一个仅授权 `captcha:VerifyIntelligentCaptcha`，把两套 AK 分别配置到 FC（届时需相应拆开环境变量名）。不要给它们授管理权限。
- **`TOTP_KEY` 不可直接轮换**：`TOTP_KEY` 目前同时派生手机号 AES-GCM 加密密钥、`phoneHash` HMAC 密钥、`hashIp` 密钥与 TOTP 密钥加密密钥。直接更换会导致已存手机号密文无法解密、`phoneHash` 与已绑手机号对不上、已启用 TOTP 失效。如确需轮换，必须先备份数据库，再用旧密钥离线解密迁移所有 `phoneEnc`/`phoneHash`/`smsLog`/`smsChallenges` 哈希与 TOTP 密文后才可切换。
- **第三方脚本供应链信任面**：阿里云验证码前端脚本 `https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js` 在主页面上下文执行，理论上可读取 `localStorage` 中的会话 token；CSP 已限制脚本源为 `self` 与 `o/g/x.alicdn.com`，未加 `unsafe-inline`。这是接入阿里云验证码 2.0 官方接入方式的固有信任面。
- **维护模式保持开启**：当前线上根页面仍为安全维护静态页、`MAINTENANCE_MODE` 默认开启。正式上线前需明确决定撤维护（恢复前端入口 `index.html`、重新构建，并在 FC 环境变量显式设置 `MAINTENANCE_MODE=false`），然后做少量真实号码的端到端冒烟测试（会产生极少量 ¥0.06/条短信费）。

## 8. 第二轮范围扩大审计整改记录（存储锁、无界增长、iframe、脚本懒加载、预算分池与跨实例限流）

1. **单快照锁与可用性瓶颈**
   - `/api/health`（加内存 IP 限频 120 次/分）和 `/api/auth-config` 移到 `await store.refresh?.()` 之前直接返回，不再触发数据库读取或全局写锁（维护模式下的拦截行为不变）。
   - `MySqlStore` 新增 `this.revision` 跟踪：`refresh()` 先执行轻量 `SELECT revision FROM bridge_state WHERE id = 1`（普通 InnoDB 读、无 `GET_LOCK`、不取大 JSON），仅当 revision 与本地一致时直接返回；不一致才读取 payload 并在内存中更新（带防回退比较防止覆盖本地刚提交的新状态）。写路径 `runMutation` 继续使用 `GET_LOCK` 全局串行锁并同步更新 `this.revision`。
   - 热数据上限与配额：`auditLog` 在热快照中最多保留最近 **5000** 条，`idempotency` 最多 **2000** 条；每组在热快照中最多保留 **1500** 张记录（超出只裁最旧的**已撤下**卡，绝不静默删除活跃卡）；新增写卡配额：单用户每天 **50** 张、单组每天 **200** 张、单组当前活跃卡上限 **500** 张（超出返回 429 `CARD_QUOTA_EXCEEDED` / `CARD_STORAGE_QUOTA`）。
   - 无损归档：MySQL 自动建表 `bridge_card_archive` 与 `bridge_audit_archive`；`runMutation` 在同一个 MySQL 事务里先 `INSERT IGNORE` 写入被热裁剪溢出的旧记录，再 `UPDATE bridge_state` 提交新 revision（任一步失败整体回滚，不丢数据；`INSERT IGNORE` 按主键幂等）。本地文件存储模式的归档在后续第 9 节也已补齐（写入 `archive-cards.ndjson` / `archive-audit.ndjson`）。
   - 管理端接口限量与分页：`GET /api/admin/group` 的 `cards`/`audit` 默认每页 100 条（`cardsLimit`/`auditLimit` 1–500，`cardsOffset`/`auditOffset` 分页，`auditEvent` 服务端筛选），返回 `cardsTotal`/`auditTotal`；`invitations` 最多返回最近 500 条；`/api/admin/audit` 最多返回最近 500 条。后台 `admin.js` 的贺卡页与操作记录页增加「上一页/下一页」分页器与操作类型下拉筛选，修复分页后分组摘要计数改用精确汇总值。
   - 新增 `GET /api/admin/archive`（仅管理员；初版仅 MySQL 模式，第 9 节起本地文件归档同样支持）直接查询归档存储，使用 `(时间, id)` 游标分页（`limit` 1–100 默认 50，返回 `nextCursor` 与 `total`），不读快照、不抢全局锁。

2. **GitHub Pages iframe 嵌入（点击劫持）**
   - 已确认 GitHub Pages 响应不带 `X-Frame-Options`/HTTP CSP，且 `<meta>` CSP 不支持 `frame-ancestors`。
   - 新增首行模块 `src/auth/frameGuard.js`（作为 `src/main.js` 第一个 import）：当 `window.self !== window.top` 时立即 `document.open/write/close` 输出独立的安全警告页（含新标签页直接打开链接，地址经 HTML 转义）并 `throw` 终止后续入口脚本执行——即使 `<iframe sandbox>` 拦截跳出，也已在自身文档内清空业务与登录 UI。
   - 新增 `public/_headers`（`X-Frame-Options: DENY` 与 `Content-Security-Policy: frame-ancestors 'none'`）：Vite 构建会复制到 `dist/_headers`，GitHub Pages 忽略它；若以后切到 Cloudflare Pages 等支持 `_headers` 的平台会自动生效。README 已修正「静态响应有 frame-ancestors 硬头」的表述边界。

3. **CAPTCHA 第三方脚本延迟加载**
   - 删除 `login.js` 启动时的 `smsFlow.preload()` 和切入注册页时的预加载，删除 `createSmsFlow` 的 `preload` 方法。
   - `ensureReady()` 只负责取公开配置与加载脚本，现在**只在用户点击「获取验证码」触发 `send()` 时才调用**。脚本加载后才 `mountInstance()` 初始化验证码实例，并通过 `instancePromise` 等待 `getInstance` 回调真正就绪（15 秒超时、失败清空可重试），同时保留初始化与验证间隔 ≥ 2.1 秒的官方安全间隔（仅首次冷启动等待，后续实例复用无需等待）。
   - 修复了一个极快重试竞态：`success`/`onClose`/`onError`/超时回调中同步清空 `instancePromise` 再 resolve/reject，避免用户在 `setTimeout` 重建定时器触发前点击拿到已消费过的旧实例。

4. **全站短信预算分池**
   - `reset` 找回通道与非找回用途分池：`register`+`bind`+`bind_old` 合并受 `SMS_DAILY_NON_RESET_LIMIT`（默认 80/天）限制，全站硬顶仍为 `SMS_DAILY_LIMIT`（默认 200/天），因此每天至少保留 **120 条**找回额度不被注册/绑定刷光。
   - 新增邀请人维度每日 `register` 发码上限 `SMS_DAILY_INVITER_LIMIT`（默认 10，按服务端 `activeInviteUser` 解析出的邀请人 `userId` 记在 `smsLog.inviterId`）和账号维度每日 `bind`/`bind_old` 合并上限 `SMS_DAILY_USER_BIND_LIMIT`（默认 10）。
   - 达到全站日预算 80% 或非找回池 80% 时各打一次 `securityLog('sms_budget', ...)` 告警日志（只在恰好跨过 80% 计数那一刻打一条，不刷屏）。
   - 短信发送明细保留在 `smsLog`（48 小时滚动），未逐条写入分组 `auditLog`（避免管理审计被正常发码淹没）。

5. **跨实例登录限速**
   - 密码登录（`/api/session` POST 密码分支）新增 MySQL 专用小表 `bridge_rate_windows` 的共享固定窗口限流：每次请求对单个主键行 `SELECT ... FOR UPDATE` 短事务（约毫秒级、只锁对应 IP/用户名的那一行，不拿全站 `GET_LOCK`、不写大 JSON 快照）做原子计数，每 IP 30 次/分、每 (IP+用户名) 8 次/分跨 FC 实例共享；DB 限流存储故障返回 503 失败关闭；低频随机清理 1 小时前旧窗口行。本地文件存储无 `pool` 时自动回退原内存 `RateLimiter`。
   - TOTP 登录挑战次数（`challenge.attempts`）本来就存在数据库 `sessions` 中、跨实例共享，无需重复迁移。其余普通写操作频率限制仍为单实例内存限频（配合网关/WAF 边缘限流更适合应对大规模分布式请求）。

6. **管理员操作作废未完成短信 challenge**
   - 管理员重置密码（`/api/admin/users/password`）、删除账号（`DELETE /api/admin/users`）、将成员移出分组（`DELETE /api/admin/members`）现在都会显式调用 `invalidateChallenges` 作废目标用户相关未完成的短信 challenge（含手机号维度）。后台重置密码确认框文案同步说明「未完成短信挑战失效、手机号绑定保留（可用解绑手机关闭）」。

## 9. 第三轮审计整改（路由白名单、双端归档与后台入口、独立配额计数、持久登录审计链、CLI 一致性、CI）

- **未知 API 路径防放大**：导出 `KNOWN_API_ROUTES` 白名单，非维护模式下所有非白名单 `/api/*` 请求在 `store.refresh()` 之前直接返回 404（`/api/health` 与 `/api/auth-config` 仍最先短路）；`apiFailureLimiter` 现统计 400/401/403/404；所有业务 API 请求前另加单实例内存通用 IP 限频（120 次/分）。回归测试断言 `KNOWN_API_ROUTES` 与 switch 分支严格一致，防后续加路由漏同步。
- **`checkSmsCode` 错误码收窄（经 0 成本真实阿里云实测）**：实测阿里云 `CheckSmsVerifyCode` 对错码、已消费旧码、非法码格式、不存在的 `schemeName` 全部统一返回 HTTP 400 + `isv.ValidateFail`。因此 catch 分支移除兜底 `statusCode === 400 || 404`，只认 `codeValue === 'isv.ValidateFail'` 返回 `false`；其余非预期 400/404（如凭据 `InvalidAccessKeyId`）打 `console.warn` 告警并抛 503 `SMS_CHECK_UNAVAILABLE` 失败关闭，不再伪装成用户输错码。
- **本地 JSON 模式无损归档 + 后台归档入口**：本地 `Store` 溢出裁剪记录先追加写入数据目录下的 `archive-cards.ndjson` 与 `archive-audit.ndjson`（`0600`，读取时按 `id` 去重防崩溃重放重复），再原子替换主快照。`Store` 与 `MySqlStore` 统一实现 `readArchive` 和 `archiveCounts`；`/api/admin/archive` 与 `/api/admin/group` 的 `cardsArchivedTotal`/`auditArchivedTotal` 在两种存储模式下均可用。管理后台贺卡页与审计页增加「查看归档」面板（游标分页、上一页/下一页用游标栈回退、显示归档总数与热点总数），页签/分组切换自动收起。`.gitignore` 增加 `data/*.ndjson`；README 提醒本地 `archive-*.ndjson` 与 `river-post.json` 一样需要纳入备份。
- **贺卡配额独立于热点审计**：新增顶层 `cardCounters` 对象映射（按东八区日期存 `d:u`/`d:g` 日计数、按分钟桶存 `m:u`/`m:g` 计数，`validateV4` 严格校验格式与上限，`completeRuntimeState` 自动清理过期键）。写卡每分钟/每日检查与递增在同一存储事务内完成，不再扫描或依赖 `auditLog`，审计移入归档后配额永不重置。活跃卡硬顶默认从 500 提到 **1500**（`CARD_GROUP_ACTIVE_MAX` 环境变量可调，200–10000），热快照每组保留上限相应调为 2500（且不低于该组活跃卡数），避免普通热组轻易撞墙。
- **持久化登录与会话审计链**：`appendAudit`、`invalidateChallenges` 抽至纯函数模块 `server/stateOps.js` 供服务端与 CLI 共用。新增持久审计事件 `login_success`、`mfa_success`（区分 `authMethod: password|totp|recovery_code`）、`logout`、`password_change`、`totp_enable`、`totp_disable`、`group_switch`、`user_add`、`role_grant`，记录 `sessionHash`（与卡片 `createdSessionHash` 同一哈希）、IP、`userAgent`（去控制字符、最长 200）等；后台审计展示登录方式、User-Agent 与新中文标签。成功事件在创建/注销会话的同一事务内写入；溢出后同样进无损归档，卡片 → 会话哈希 → 登录 → 退出全链路长期可查。**失败登录刻意不逐条写 `auditLog`**（避免暴力破解每次触发全局锁+整行快照写放大），继续走 stdout `securityLog`（已补 `userAgent`）与跨实例 `bridge_rate_windows` 限速。
- **CLI 与运维函数一致性**：`scripts/users.js` 的 `add`/`password`/`remove` 写入审计（操作者 `CLI运维`），`password`/`remove` 作废目标未完成短信挑战，`remove` 补写 `authorAccount` 署名快照（此前 CLI 删号匿名卡丢 `userId` 后不可溯）。`scripts/admin-handler.js` 的 `create-user`/`grant-admin` 写入 `user_add`/`role_grant` 审计。修复 `scripts/admin-fc.js` 打包缺文件 bug：原先只拷 `server/store.js`，未拷 `store.js` 依赖的 `sms.js` 与新模块，现改为复制整个 `server/` 目录。
- **开发入口与 CI**：新增 `index.dev.html`，`vite.config.js` 仅在 `command === 'serve'` 时把 `/` 映射到它，`scripts/dev.js` 显式传 `MAINTENANCE_MODE=false`，`npm run dev` 恢复完整应用开发（生产 `index.html` 维护页不动）。新增可重复执行的 `scripts/test-security.mjs` 与 `npm test`（本地起随机端口 mock 阿里云上游、临时数据目录、测试后清理并显式退出，不触网不触库）；`.github/workflows/pages.yml` 新增 `test` job（语法检查、`npm run test`、`npm audit --omit=dev`）作为 `build`/`deploy` 前置门禁，并将所有 `actions/*` 固定到当前 tag 对应的 commit SHA。

## 10. 上线前 4 路并行子代理预审及复核修复记录

用 4 个只读子代理分别核查了「后端鉴权与存储事务」「短信/challenge 状态机与预算」「前端契约/CSS/CSP/构建」「CLI/CI/线上配置/撤维护 runbook」，随后主代理实测复核并修复了以下问题（全程保持维护模式开启）：

- **`guard` 日志挤掉 `send` 预算记录（子代理实测复现并阻断，已修）**：原 `pruneSmsLog` 将 `send`/`attempt`/`guard` 混在一起 `.slice(-5000)`，未认证 `/api/password/reset` 每次写 `guard` 且超限时也继续追加，批量源 IP 刷满 5000 条会把当天 `send` 记录裁掉，导致 60 秒重发、单号日限和日预算失忆。修复：
  - `pruneSmsLog` 按类型独立裁剪：`send` 按 48h TTL + 独立额度保护（上限 `min(5000, max(1000, 3×SMS_DAILY_LIMIT))`，远大于 48 小时正常发送量，绝不被非 `send` 行挤掉）；`attempt` 独立上限 1500；`guard` 仅保留最近 15 分钟窗口内最多 500 行。`validateV4` 的 `smsLog` 总条数上限相应调为 8000。
  - `consumeSmsGuard` 在已超限时直接返回 429，**不再追加新 `guard` 行**。
  - 新增 `ipRateKey()`：IPv6 规范展开后按 `/64` 段聚合（含 `::` 与内嵌 IPv4 尾），IPv4-mapped IPv6 归一化为 IPv4；`hashIp`（持久 `send`/`guard`/`suffix` 哈希桶）和内存 `ipKey`/`nameKey` 统一使用它，防止单台机器在 `/64` 内轮换源地址绕过限流；审计中的 `ip` 字段仍保留精确原始 IP 便于溯源。已用回归测试验证 6000 条 guard 后 60s 限频仍触发。
- **重发失败恢复被顶掉的旧 challenge（子代理复现，已修）**：`/api/sms/send` 预占记录 `supersededIds`，若服务商拒绝发码触发回滚，除删除预占日志与新 challenge 外，把仍在有效期内的旧 challenge 恢复为 `consumed=false`（并移除 `consumedAt`），避免重发失败反而让已收到的旧验证码作废。已用回归测试验证失败重发后原验证码仍能成功重置密码。
- **桌面端短信自助找回按钮超屏不可达 + QQ 文案被覆盖（子代理 Chromium 复现，已修并用真实 Chrome CDP 复测通过）**：
  - 原桌面 `.auth-panel` 为 `overflow: hidden` 且表单绝对定位，展开短信找回后提交按钮在 1080p/900p 下超出视口且滚轮滚不动。先改为给滚动面板自身铺白色背景与流式布局（`:has()` 选择器），并对展开找回表单压缩二维码高度（`max-height: clamp(90px, 12vh, 135px)`）与字段行距：1920×1080、1440×900 实测按钮无需滚动即在白底内完整可见（1440×900 按钮底 869 < 面板底 886）；1366×768、1366×650 在白色滚动面板内鼠标滚轮可平滑到达按钮（无跑出白底外问题）。注册按钮在低高度桌面也同步修正紧凑行距与可滚性。
  - 修复原有的 QQ 联系行 `<p class="auth-recovery-contact">` 兼任 `data-description` 被聚焦提示覆盖成「用于登录」的问题：拆成独立的 `<div class="auth-description-wrap">` 动态提示/报错区，QQ 联系行永久保留；补充 `phoneSuffix` 的聚焦说明文案。
  - 全部 8 组（4 种桌面视口 × 找回/注册）经无头 Chrome CDP 真实滚轮事件与截图验证 PASS。
- **后台归档分页按钮 `disabled` 被 `syncBusy()` 覆盖（已修）**：归档视图「上一页/下一页」改用不带 `data-admin-action` 的普通按钮，且点击处理器内部二次判断边界状态，不再受全局 `actionPending` 状态重置影响，末页不会因刷新窗口期误点回到第 1 页而错位。
- **小项清理**：多分组但未启用 TOTP 的选组登录持久审计记为 `login_success`（而非 `mfa_success`），`securityLog` 同步修正；`checkGroups`/`checkUsers` 对组名采用 `isValidGroupName` 并校验组/用户 ID 匹配 `^[A-Za-z0-9-]{1,64}$`，使导入/迁移校验与审计、`cardCounters` 键格式一致（生产 UUID 与正常中文组名均满足）。
- **运营子代理唯一未验证项已补查**：用本机 git 凭证对 GitHub API 做只读 GET，确认 Actions Variable `VITE_API_ORIGIN` 当前值精确为 `https://bridge-post-ifyqpqkzla.cn-hangzhou.fcapp.run`。运营子代理另已线上只读确认：FC 配置（Node 20、VPC、`TRUST_PROXY=1`、`ALLOWED_ORIGINS=https://mcbtjnb.github.io`、短信/验证码全部环境变量与本地 `~/.bridge-sms-secrets.json` 完全一致）、RDS `Running` 与 `bridge_app` 权限正常、Actions 固定 SHA 与官方 tag 当前 commit 一一相等、撤维护后 FC `MAINTENANCE_MODE=false` 不会被 `deploy-fc.js` 覆盖。

## 11. 前端安全专项审查（HEAD `40f589e` 报告）处理记录

- **采纳并已修**：
  - **CSP `<meta>` 注入顺序**：原 Vite 插件 `injectTo: 'head'` 在产物中排在入口 `<script>`/`modulepreload`/样式表之后（meta CSP 对其前文资源不生效）。改为 `transformIndexHtml` 的 `{ order: 'post', handler }` 把 CSP `<meta>` 字符串直接插入 `<head>` 紧后面，保证为 `<head>` 内第一个元素；`scripts/test-security.mjs` 新增生产构建断言（`ok 14`）。
  - **BroadcastChannel 不再传原始 token**：`session`/`group`/`logout` 广播消息不再携带 token，只发信号类型；接收端从 localStorage 读取共享 token 处理（logout 仅在本地 localStorage 已清空且无新 token 时执行退出，避免误杀刚在新标签登录的新会话），跨标签登出仍由浏览器原生 `storage` 事件携带旧值兜底。
  - **TOTP 启用成功后清除隐藏 DOM 密钥残留**：`totpEnableForm` 提交成功分支补充清除二维码 `src`（`removeAttribute`）与密钥 `textContent`，与取消/退出路径行为一致；恢复码仍保留到用户点击「我已保存恢复码」或退出（防误关丢码）。
- **判断为已知边界或不适用、未改**：
  - 生产入口仍为维护页（刻意保持维护模式，撤维护时恢复根 `index.html` 并 push 触发 Pages 重新构建）。
  - Bearer token 存 localStorage 的根因是前端在 GitHub Pages、后端在 FC `fcapp.run` 的跨源架构（不同源无法下发 Cookie），如需消除需独立自定义域名 + 同源反向代理/CDN。
  - **不启用 SRI 固定哈希**：阿里云 `AliyunCaptcha.js` 在固定 URL 原地更新且无官方版本化 URL/固定 SRI，写死哈希会在供应商更新脚本时直接阻断所有短信发码；跨源 iframe 沙箱非官方 SDK 支持的接入形态。维持点击发码才懒加载 + 现有 CSP 白名单。
  - GitHub Pages 不支持自定义响应头（`_headers` 被忽略）：保留首行 `frameGuard.js` 防嵌入缓解；若未来要 HTTP 级 `frame-ancestors`，可直接用支持 `_headers` 的 Cloudflare Pages 等托管现有构建产物（`public/_headers` 已就绪）。

## 12. 正式撤维护上线记录

经用户明确授权撤下安全维护正式上线。根 `index.html` 恢复为生产应用入口（与 `f70f7a2` 及 `index.dev.html` 内容一致），在 FC `bridge-post-2027` 环境变量中显式设置 `MAINTENANCE_MODE=false`（合并保留原有全部环境变量，`deploy-fc.js` 后续部署也会保留该项），撤维护后 `/api/health` 实测 `200`、`/api/auth-config` 返回 `smsEnabled:true` 且 CORS `Access-Control-Allow-Origin: https://mcbtjnb.github.io` 正常。前端经 push 触发 `.github/workflows/pages.yml`（`test` → `build` → `deploy`）发布到 GitHub Pages。
