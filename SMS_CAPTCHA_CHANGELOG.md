# 短信验证码与人机验证改动记录

本文记录本次为跨年网站（`2027_Bridge`）接入「阿里云短信认证 + 阿里云验证码 2.0」所做的全部改动，供后续维护和排障参考。**本文不包含任何密钥或真实手机号。**

## 1. 服务与账号侧配置（已完成）

- **短信认证（号码认证服务 PNVS，API 版）**
  - 个人实名账号已开通，按量后付费（约 ¥0.06/条，发送失败不计费，核验免费），未购买套餐包。
  - 系统赠送签名：`恒创联众`
  - 赠送模板：注册 `100001`、重置密码 `100003`、绑定手机号 `100004`（`templateParam` 传 `{"code":"##code##","min":"5"}`，由阿里云生成并校验，支持 `CheckSmsVerifyCode` 闭环）。
  - 参数固定：6 位纯数字（`CodeLength: 6`、`CodeType: 1`）、有效期 300 秒、重发覆盖旧码（`DuplicatePolicy: 1`）、60 秒重发间隔、`ReturnVerifyCode: false`（绝不把验证码返回到业务接口响应里）。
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
  - 限频规则（基于事务内 `smsLog` 记录计算）：同手机号 60 秒 1 条、1 小时 3 条、24 小时 5 条；同 IP（哈希存储）1 小时 15 条、24 小时 40 条；**全站每日硬上限默认 200 条**（可用环境变量 `SMS_DAILY_LIMIT` 调整，按东八区日期划分）。验证码错误 15 分钟内满 5 次锁定 15 分钟。

- **`server/store.js`（修改）**
  - 顶层状态新增可选数组 `smsLog`（保存 `send` / `attempt` 记录，含时间戳和哈希值，不含明文手机号），每次事务 `completeRuntimeState` 自动修剪为最近 48 小时、最多 5000 条，保证快照大小可控；跨 FC 实例依赖现有 MySQL `GET_LOCK` 事务天然一致。
  - `validateV4` / `checkUsers` 新增对 `phoneEnc` / `phoneHash` / `phoneMasked` 的格式校验及**手机号哈希全站唯一性校验**；`AUDIT_EVENTS` 新增 `password_reset_sms`、`phone_bind` 两种审计事件。

- **`server.js`（修改）**
  - `MAINTENANCE_MODE` 改为 `process.env.MAINTENANCE_MODE !== 'false'`（**默认仍为开启**，生产环境行为不变；只有显式设环境变量 `MAINTENANCE_MODE=false` 才关闭，供本地测试使用）。
  - 新增路由：
    - `GET /api/auth-config`：公开返回前端需要的 `sceneId`、`prefix` 和 `smsEnabled`（这些本身需在浏览器端使用，不是秘密）。
    - `POST /api/sms/send`：发码前强制先过 `VerifyIntelligentCaptcha` 服务端验签，再在 MySQL 事务里原子完成「邀请码有效性 / 手机号查重或重置账号查询 / 跨实例频控」并写入预占发送记录，最后在**锁外**调用阿里云发码 API；若阿里发码失败会删除预占记录退还配额。
    - `POST /api/password/reset`：凭绑定手机短信码重置密码。重置成功会更新 scrypt 密码哈希、作废旧邀请码并轮换新邀请码、**删除该用户全部登录会话（踢下线）并断开其 SSE 长连接**，清除该手机号错误尝试计数，写入审计日志。
    - `PUT /api/profile/phone`：已登录用户凭短信码绑定或更换本人手机号（需已过登录鉴权，无需再过一次人机验证）。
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
  - **找回密码防探测规则（追加）**：用户须先输入用户名和「手机号后四位」（页面提示 `请填写手机号后四位：`），前端先检查格式通过后才唤起人机验证；后端先验人机验证票据，再在事务里解密手机号用 `timingSafeEqual` 常量时间比对后四位，匹配才发短信。**页面全程不显示手机号任何一位数字**（`reset` 发码响应也不返回 `maskedPhone`）。后四位输错会计入防爆破次数（15 分钟内错 5 次锁 15 分钟）并计入全局 IP 失败限流。
  - 对桌面和小高度屏幕调整了注册面板纵向位置与紧凑行距，避免字段过多遮挡大标题或超出视口；移动端沿用原生可滚动面板布局。

- **`src/auth/profile.js` / `profile.css`（修改）**
  - 个人中心新增第 6 个页签「绑定手机」，tab 网格改为 6 等分自适应；已登录用户可查看脱敏绑定号码并绑定或更换手机号。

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
| `SMS_TEMPLATE_REGISTER` / `SMS_TEMPLATE_RESET` / `SMS_TEMPLATE_BIND` | 三个赠送模板编号 |
| `SMS_DAILY_LIMIT` | 全站每日短信硬上限（默认 `200`） |

## 5. 运维与注意事项

- **维护模式**：上线此功能时网站仍处于安全维护模式（`MAINTENANCE_MODE` 默认 `true`，前端根 `index.html` 仍是维护静态页），普通访客看不到注册/找回界面。正式开放前需由管理员明确决定把 `MAINTENANCE_MODE` 关闭并恢复原前端 `index.html`（维护前版本见 git 历史）。
- **成本兜底**：即使人机验证被高级打码或真人手动通过，攻击者没有目标手机也无法通过短信核验；同时受同手机号/同 IP 限频与全站每日硬上限保护，极端情况下一天短信费用封顶约 `SMS_DAILY_LIMIT × 0.06` 元。可在阿里云费用中心设置预算告警进一步兜底。
- **更换手机号旧码失效**：换绑手机号或重置密码会使旧会话失效；短信验证码每次重发会自动作废上一条验证码。
