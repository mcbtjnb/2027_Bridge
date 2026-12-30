# 新年邮局 · 你好，2027

基于 **Vite + Three.js + 原生 JavaScript + Node.js** 的跨年网站。访客登录到分组后，可以在河边雪夜写贺卡、选择卡纸并投入三维信箱；同组成员共享贺卡，并通过实时事件看到新记录。

场景包含大使桥、对岸城市、河面、滨河步道、小邮局、绿色信箱、长椅、转盘和秋千。跨年后小邮局自动开放，点击小屋或“查看全部贺卡”可进入完整的软木贺卡墙。

## 功能

- 多分组身份：同一用户可加入多个分组，登录时选择分组，个人中心可加入或切换分组。
- 邀请注册：新用户凭单次邀请码加入邀请人所在分组，注册后返回登录页；普通用户不能创建分组。
- 个人中心：查看和复制邀请码、修改用户名、修改密码、启用 TOTP。
- 独立管理后台：仅管理员可见入口，管理分组、成员密码、邀请码及贺卡；提供作者账号核对、撤卡历史和操作审计，普通接口不返回真实投稿账号。
- 同组共享：贺卡保存在服务端，所有组员看到相同记录。
- 实时同步：同组新贺卡通过 SSE 推送，断线后自动重连。
- 贺卡编辑：收件人、主题、正文、登录用户名署名或匿名、五种纸色和三种花纹。
- 投递仪式：最终确认后，三维贺卡飞入信箱，成功后才提交服务端。
- 新年开放：设备本地时间到 2027 年 1 月 1 日 0 点后，售卖窗自动打开。
- 跨年烟花：零点后城市后方持续发射三维烟花，包含火箭、爆裂、拖尾和建筑遮挡。
- 两种展示：三维小屋展示最近 8 张，完整贺卡墙展示本组全部记录。
- 会话恢复：刷新后自动登录；支持退出、会话失效处理和移动端布局。

前端运行时依赖 Three.js；后端使用 Node.js 内置模块、`mysql2` 和 `otpauth`。本地开发默认使用 JSON 文件存储，设置 `DB_HOST` 后切换为 MySQL，阿里云函数计算（FC）生产部署使用现有 RDS。Authenticator 二维码由本地 `qrcode` 模块按需生成，不调用第三方二维码服务。

## 项目位置与组成

当前网站以 `bridge/` 为项目根目录，前端、后端、管理脚本、静态资源和运行数据都在这个目录内。

| 内容 | 位置 |
| --- | --- |
| 前端源码 | `src/` |
| 图片、字体和贴图等静态资源 | `public/` |
| Node.js 后端与数据校验 | `server.js`、`server/` |
| 用户管理与开发启动脚本 | `scripts/` |
| 用户、分组、会话、贺卡和邀请记录 | `data/river-post.json` |
| 生产静态文件 | `dist/`，由 `npm run build` 生成 |

安装依赖、开发、构建、用户管理和正式启动都在 `bridge/` 中执行。生产运行使用 `npm start`，由 `server.js` 同源提供前端静态文件和后端 API。

## 环境要求

- Node.js 20 或更高版本。
- 支持 WebGL 2 的浏览器。

## 本地开发

在本目录执行：

```bash
npm ci
npm run dev
```

`npm run dev` 会同时启动：

| 服务 | 默认地址 | 用途 |
| --- | --- | --- |
| Vite | `http://127.0.0.1:5173` | 前端开发、热更新 |
| Node API | `http://127.0.0.1:8787` | 登录、贺卡和实时事件 |

开发与 API 服务默认都只监听回环地址 `127.0.0.1`。开发模式由 `vite.config.js` 的 `dev-entry-html` 插件把 `/` 映射到开发专用入口 **`index.dev.html`**（与生产 `index.html` 一致，生产 `npm run build` 不使用它），且 `scripts/dev.js` 会给本地 API 子进程设置 `MAINTENANCE_MODE=false` 确保本地联调不受线上开关影响，直接执行 `npm run dev` 即可调试完整前端与 API。`scripts/dev.js` 会把 `HOST`（默认 `127.0.0.1`）同时传给 Node API 和 Vite；`dev.js` 处理 `SIGINT`、`SIGTERM` 和 `SIGHUP`，退出或终端挂断时会清理 API 与 Vite 两个子进程。

Vite 已将 `/api` 代理到 `http://127.0.0.1:8787`。`vite.config.js` 还配置了开发期防护：

- `server.allowedHosts` 限定为 `localhost`、`127.0.0.1`、`::1`，拒绝带外部域名 Host 头的请求（DNS 重绑定防护）。
- `server.fs.deny` 明确拒绝 `data/`、`server/`、`scripts/` 目录、`server.js`、`vite.config.js`、全部 `*.md`（含审计报告）、`package-lock.json` 等锁文件、`.env*`、证书与私钥文件（`*.crt`/`*.pem`/`*.key`）以及 `*.bak`/`*.orig`/`*.tmp`/`*.log`/`*.lock` 备份与临时文件。这些规则同时覆盖项目内路径请求和 `/@fs/` 文件系统路径请求。

不要将 Vite 手动加上 `--host 0.0.0.0` 暴露到局域网或公网：Vite 根目录包含后端源码、管理脚本和 `data/` 数据目录，开发服务器不是公开访问入口。

如需分别启动两个进程：

```bash
npm run server   # 终端一：API，默认 127.0.0.1:8787（代码默认 MAINTENANCE_MODE 开启；本地单独调试 API 时可加 MAINTENANCE_MODE=false）
npm run dev:client  # 终端二：Vite，默认 127.0.0.1:5173
```

### 跨设备测试

跨设备或局域网测试请使用受控生产构建加 HTTPS 反向代理，不要公开运行中的 Vite 开发服务器：

1. 在项目根目录执行 `npm run build` 生成最新 `dist/`。
2. 以回环地址运行生产服务，例如 `HOST=127.0.0.1 PORT=4173 npm start`。生产服务只提供 `dist/` 和 `/api`，不经过 Vite 文件服务，不会暴露 `data/` 或后端源码。
3. 在受控主机上配置仅对受信测试设备/网段开放的 HTTPS 反向代理（配置示例见“数据保存与部署”一节），将请求转发到 `http://127.0.0.1:4173`；用防火墙或安全组限制来源，测试结束后及时关闭或收紧入口。

## 生产构建与预览

```bash
npm run build
npm run preview
```

默认打开 `http://127.0.0.1:4173`。此时 Node 同源提供静态文件和 `/api`，不需要再启动 Vite。

正式运行可使用：

```bash
npm start
```

`start` 和 `preview` 均不硬编码 `--port`，端口与监听地址按以下优先级解析：

- 端口：CLI `--port`（如 `npm start -- --port 8080`）> 环境变量 `PORT`（如 `PORT=8080 npm start`）> 默认值 `4173`。
- 监听地址：CLI `--host`（如 `npm start -- --host 127.0.0.1`）> 环境变量 `HOST` > 默认值 `127.0.0.1`。

生产服务默认只监听回环地址。公网或局域网访问应由 HTTPS 反向代理连接本机回环端口，不要把 Node 直接绑定到 `0.0.0.0` 或 `::` 暴露源站。

自定义端口、监听地址或数据目录示例：

```bash
PORT=8080 DATA_DIR=/path/to/private-data npm start
npm start -- --port 8080 --host 127.0.0.1
DATA_DIR=./private-data PORT=9000 npm run preview
```

`DATA_DIR` 的相对路径固定以项目根目录 `bridge/` 为基准解析，不受执行命令时当前工作目录的影响（例如 `DATA_DIR=private-data` 始终指向 `bridge/private-data/river-post.json`）。`npm start`、`npm run preview`、`npm run server` 和 `npm run users` 遵循同一规则。部署时必须运行 `server.js`；仅上传 `dist/` 不会包含登录和共享贺卡功能。

## GitHub Pages 前端

`.github/workflows/pages.yml` 使用 GitHub 官方 Pages Actions 构建并发布 `dist/`。仓库 Pages 来源选择 **GitHub Actions** 后，推送到 `main` 或手动运行 **Deploy Pages** 即可发布到 `https://mcbtjnb.github.io/2027_Bridge/`。

工作流将 `VITE_BASE_PATH` 设置为 `/${仓库名}/`，本地构建默认仍为 `/`。前端运行时资源通过 `import.meta.env.BASE_URL` 生成路径，开发、同源生产和项目页部署共用同一套代码。

后端 API 域名确定后，在仓库 **Settings → Secrets and variables → Actions → Variables** 中新增 `VITE_API_ORIGIN`，值只填源站，例如 `https://api.example.com`。重新运行 Pages 工作流后，登录、共享贺卡和 SSE 请求会发往该源站，构建出的 CSP 也会只允许这个额外 API 源。该值不是密码，不要在其中填写 token、AK 或数据库凭据。

API 地址未配置时，Pages 前端请求同源 `/api`；完整登录和共享功能仍需单独部署 Node 后端并配置对应的跨源访问规则。

## 阿里云 FC + RDS 短期部署

`scripts/deploy-fc.js` 使用本机 `ALIYUN_PROFILE`（默认 `christmas`）创建独立的 `bridge-post-2027` 函数、`bridge_post` 数据库和 `bridge_app` 普通账号。它复用现有杭州 RDS、VPC 和 FC 的 HTTPS 触发器，不创建 ECS 或新 RDS，也不要求单独购买域名。

```bash
npm run deploy:fc
```

脚本输出 `apiOrigin` 后，将其设为仓库 Actions 变量并重新发布 Pages：

```bash
gh variable set VITE_API_ORIGIN --repo mcbtjnb/2027_Bridge --body "https://<函数触发器域名>"
gh workflow run "Deploy Pages" --repo mcbtjnb/2027_Bridge --ref main
```

部署打包只包含后端源码和生产依赖，不包含 `.git`、本地数据、审计报告、前端 `src/` 或部署 SDK。重复部署复用函数中已有的数据库凭据和 `TOTP_KEY`；函数尚不存在而专用账号已存在时，脚本会重置该专用账号密码以恢复中断的首次部署，不会重置其他项目账号。

数据库环境变量为 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`。`ALLOWED_ORIGINS` 是逗号分隔的精确 Origin 白名单，本项目为 `https://mcbtjnb.github.io`，不包含页面路径。API 支持 OPTIONS 预检和 `Authorization` / `Content-Type` 请求头；其他跨站 Origin 会被拒绝。

MySQL 使用带版本号的 JSON 快照、事务和跨进程写锁；每个 FC 实例仍保留内存中的会话和限流状态，并通过 2.5 秒快照同步向本实例的 SSE 客户端传播其他实例的变更。免费额度和可能产生的超额费用以阿里云账单为准。

真实数据迁移是独立的显式操作：

```bash
npm run migrate:mysql
```

该命令会先备份 `data/river-post.json`，在临时副本上完成 v1–v3 到 v4 的升级和校验，再通过无公网触发器的临时管理函数在 VPC 内导入；原始 JSON 不会被改写，完成后删除管理函数和临时副本。只有目标 MySQL 为空时才导入，目标非空会拒绝覆盖。备份文件由 `data/*.json` 规则排除在 Git 之外。不要在未确认备份和目标数据库的情况下对真实数据执行迁移。

需要另外创建独立账号和分组时运行：

```bash
npm run admin:fc -- create-user
```

默认创建用户 `管理员` 和分组 `管理员的小组`，返回一次随机初始密码及邀请码，随后删除管理函数。初始密码只用于首次登录，登录后应立即修改。初始账号需要由管理命令授予管理员角色；管理员在独立后台管理分组、成员、邀请码和贺卡，普通账号仍只使用个人中心。

当前短期方案计划在 **2027-01-26 00:00（北京时间）** 后停用：RDS 不续费，另行删除 `bridge-post-2027` 函数；RDS 到期本身不会删除 FC 函数。到期清理命令：

```bash
aliyun fc DeleteFunction --profile christmas --region cn-hangzhou --functionName bridge-post-2027
```

函数调用和存储仍有超出免费额度的可能。请在[阿里云预算管理](https://help.aliyun.com/zh/user-center/how-to-manage-a-budget)中设置月度预算及 50% / 80% / 95% 告警；本次未能通过现有 CLI 完成预算告警配置。

## 登录、邀请注册与分组

登录窗口只有“用户名”和“密码”两个字段。后端根据用户名和用户自己的密码哈希核验身份，再从用户档案取得分组；前端不提交分组名称。

- 用户名长度为 1–20 字，在全站唯一，不能与其他分组的用户重名。
- 已有用户可以使用原来的 6–64 位密码登录，不会因为新密码规则而被锁定。
- 每个用户都有独立的随机 salt 和 `scrypt` 密码哈希，不保存明文密码。
- 登录成功后签发 32 字节随机会话 token，有效期 7 天；过期会话由服务端拒绝并清理。
- 登录、注册和修改密码接口设有速率限制与 scrypt 并发配额，防止口令爆破与哈希计算资源耗尽；API 的 400/401/403 失败按 IP 累计，达到阈值返回 `429`。管理入口另有每 IP 每分钟 60 次限制。公网部署仍建议在 HTTPS 反向代理层同步配置限流。
- 发卡按共享存储中的审计记录限流：每用户每组每分钟最多 5 张，每组全用户每分钟最多 30 张；超限返回 `429 CARD_RATE_LIMITED`。IP 失败限流是实例内存状态，多实例间不共享；发卡限流随 MySQL 共享。
- 服务端只保存 token 的 SHA-256 哈希；原始 token 保存在当前浏览器的 localStorage。
- 浏览器不保存密码；退出后的登录表单为空白。
- 退出登录只注销当前会话，不删除成员、分组或贺卡。
- 管理员移除用户后，该用户的会话失效，已有贺卡和邀请历史继续保留。
- 会话失效后页面返回登录窗口，当前分组数据会从页面展示中清除。

localStorage 按源隔离。`localhost` 与 `127.0.0.1`、不同端口和不同协议各自保存独立登录状态，但可以连接同一个后端分组。

登录页的“忘记密码或用户名”打开找回信息页，显示“请和网站管理员联系，QQ号：3550558896”及管理员二维码。图片保存在本地 `public/assets/qq-contact.jpg`。

### 新用户注册

点击“新用户？（使用邀请码注册）”进入独立注册页，依次填写：

| 顺序 | 字段 | 规则 |
| --- | --- | --- |
| 1 | 邀请码 | 12 位，显示为 `XXXX-XXXX-XXXX`，必填 |
| 2 | 用户名 | 1–20 字，在全站唯一 |
| 3 | 设置密码 | 8–64 位，同时包含大写字母、小写字母和数字；建议包含特殊符号 |
| 4 | 确认密码 | 必须与设置密码完全一致 |

注册页会实时显示四项密码要求，并显示“建议包含特殊符号”。特殊符号是强度建议，长度、大写字母、小写字母和数字是服务端的强制校验规则。个人中心改密和管理员设置密码的命令也会显示这条建议。

注册成功后不自动登录，而是返回登录页并带入用户名；随后使用新用户名和密码登录。

- 邀请码只属于邀请人当前所在分组，注册不会创建新分组，也不能通过请求参数指定其他分组。
- 所有成员的当前邀请码全站唯一，并且不会与已使用的历史邀请码重复。
- 每个邀请码自生成起有效期为 30 天；过期或轮换后的旧码立即失效，不能用于注册。
- 每个邀请码只能成功注册一人；成功后邀请人的邀请码立即轮换，新成员同时获得自己的邀请码。
- 邀请码泄露或不再需要外发时，可主动轮换（重新生成）当前邀请码，使旧码立即失效，而不必等旧码被他人使用。
- 无效、过期或已使用的邀请码、弱密码、密码不一致或用户名重名均不会消耗有效邀请码。并发使用同一个邀请码时只有一人能成功。
- 邀请历史保存邀请码的 SHA-256 哈希、邀请人、被邀请人、分组和使用时间；已使用邀请码不以明文保存。

### 个人中心

登录后点击右下角“个人中心”，可以：

- 查看并复制自己的邀请码。打开该选项时重新获取服务端记录，因此能看到轮换后的新码。
- 修改用户名需符合长度和全站唯一规则。第一次点击会展示待确认的新用户名，第二次点击“确认修改”才保存，取消不会提交。用户名只用于登录和系统自动署名，不提供自定义署名输入。
- 输入原密码、新密码和确认新密码来修改密码。新密码使用上述强度规则；修改成功后轮换当前邀请码，并使包括当前 token 在内的全部旧会话 token 失效：服务端签发新 token，当前设备自动保存并继续使用（保持登录），其他设备退出登录。
- 在邀请码页输入当前密码并点击“主动轮换邀请码”，可立即作废旧码并生成有效期 30 天的新码。

### 多分组与管理员权限

- 用户的 `groupId` 是默认分组，`memberships` 保存全部分组关系；每个会话通过 `session.groupId` 独立选择当前分组，切换不会影响其他会话，也不会合并不同分组的贺卡。
- 登录时多分组用户先验证密码，再选择分组；启用 TOTP 的用户还需完成动态码验证。
- 个人中心“我的分组”可切换当前分组，或使用另一个分组的邀请码加入并切换。加入成功会消耗并轮换邀请码；已是成员时返回 `GROUP_ALREADY_JOINED`，不会消耗邀请码。管理员在独立后台创建新分组，创建后自动加入并进入该分组。
- 默认分组沿用原邀请码字段，新建或后加入的分组各自拥有独立邀请码。个人中心展示的是当前分组的邀请码，注册和加入时会按邀请码绑定到正确分组，避免误邀请到默认分组。
- 管理员由无公网触发器的管理命令授予，默认授予用户 `管理员`：

  ```bash
  npm run admin:fc -- grant-admin
  ```

- 管理员登录后通过独立的“管理后台”按钮进入管理面板；普通个人中心不显示管理功能，普通贺卡墙仍按新年时间开放。
- 管理后台可查看全部分组及成员，创建、改名和删除分组，重置成员密码、轮换指定分组邀请码、移出成员或删除账号，并查看邀请历史。不提供管理员委派入口，普通成员无法通过任何公开 API 升权。
- 分组或账号删除、成员移出均有后端校验和危险操作确认；不能删除最后一个有效分组、最后一个管理员或通过自己的管理入口执行高风险自助操作。只属于待删分组的用户须先处理，避免产生无组账号。
- 管理员可不受零点开放限制，在后台查看贺卡、核对投稿账号并撤卡。后台同时展示投稿时账号名、当前用户名、完整账号 ID、会话指纹和连接 IP；IP 只作辅助核对，作者归因以登录账号为准。
- 撤卡与删组采用软删除：贺卡、投稿账号、撤卡人、撤卡时间及操作审计保留，墓碑分组只读。公开贺卡墙只展示当前有效组最新 200 张未撤卡，超过 200 张不会从管理员历史中消失。
- `auditLog` 与业务写入在同一事务中持久化，后台“操作记录”可核对发卡、撤卡、分组变更、改名、删号、成员移除、密码重置和邀请码轮换。该记录用于应用内追溯，不构成对现实操作者或数据库不可篡改性的证明。
- 匿名卡对普通成员仍只显示“匿名”，普通会话、贺卡及 SSE 接口均不返回真实作者、IP 或会话指纹。

### TOTP 双因素验证

个人中心的“动态验证”页支持 Microsoft Authenticator 等标准 TOTP 应用：

1. 输入当前密码，获取二维码和手动账号密钥。
2. 使用 Authenticator 扫码，输入当前 6 位动态码确认启用。
3. 保存页面只展示一次的 8 个恢复码；每个恢复码只能使用一次。
4. 启用后登录先验证密码，再验证动态码或恢复码；动态码挑战 5 分钟内有效，正式会话在验证成功后才签发。
5. 停用需要同时验证密码和动态码，也可使用恢复码。启用、停用及修改密码都会撤销旧会话。

TOTP 使用 30 秒时间窗口，服务端允许相邻一个窗口并记录最后使用的计数，拒绝同一动态码重放；恢复码只保存 SHA-256 哈希。连续 5 次错误动态码会使当前挑战失效，登录和动态验证接口另有限流。密钥使用 AES-256-GCM 加密后保存，临时设置记录 10 分钟后失效。

`TOTP_KEY` 是用于加密 TOTP 密钥的 32 字节随机十六进制密钥。`scripts/deploy-fc.js` 首次部署自动生成，后续部署复用 FC 中已有值，请勿更换或提交到公开仓库。本地需要测试动态验证时可设置：

```bash
TOTP_KEY=<64 位十六进制密钥> npm run dev
```

未启用 TOTP 的账号继续使用原用户名和密码登录，不受影响。修改密码会清除未完成的设置，但保留已启用的 TOTP；恢复码不再重复展示，丢失后只能通过其他有效恢复码或管理员重置流程处理。

## 用户管理

通过离线命令添加、重置密码、查看和移除用户。先停止 `npm run dev`、`npm start` 或 `npm run preview`，避免管理命令与运行中的服务同时写数据文件（存储层也会通过写锁拒绝并发写入）。

CLI **不再接受 `--password` 或 `--code` 参数**，避免秘密进入 shell 历史、进程列表（`ps`）或 CI 日志。密码与查询邀请码统一通过隐藏终端输入或 stdin 读取：交互式终端不回显密码并二次确认；非 TTY 的管道输入按行读取（密码依次读“密码”“确认密码”两行，邀请码读一行）。

```bash
# 添加用户；分组不存在时会由管理员命令创建；随后按提示隐藏输入并确认密码
npm run users -- add --name "林澈" --group "跨年一组"

# 重置已有用户密码；按提示隐藏输入（或从 stdin 读取两行密码）
npm run users -- password --name "林澈" --group "跨年一组"

# 查看已登记用户，不显示密码哈希或会话 token
npm run users -- list

# 根据已使用的邀请码查询邀请来源；按提示输入或从 stdin 读取邀请码，不用 --code
npm run users -- trace

# 移除用户并注销其会话，不删除已投贺卡或邀请历史
npm run users -- remove --name "林澈" --group "跨年一组"
```

### v1 继承共享密码的重置

v1 数据迁移到后续版本时，同组成员沿用原 v1 共享密码对应的 salt 和密码哈希；迁移本身不会把共享哈希拆成每人独立的新随机盐。对于仍在使用 v1 继承共享密码的成员，管理员应在停服后执行 `npm run users -- password --name "用户名" --group "分组"` 为其设置独立新密码。重置会为该成员生成独立的 salt 和 `scrypt` 哈希，使旧共享密码对该账号失效。

完成后重新启动服务。`DATA_DIR` 对管理命令同样有效（相对路径固定以项目根 `bridge/` 为基准），必须与运行服务指向同一个目录。

`trace` 会显示邀请人、被邀请人、分组和使用时间。成员改名后同时显示当前用户名与注册时用户名；成员被移除后仍可根据历史快照溯源。尚未使用的邀请码没有注册记录，可在持有者的个人中心查看。

## 贺卡流程

1. 点击“写一张贺卡”，填写收件人、主题和正文，选择使用登录用户名署名或匿名，并选择卡纸。
2. 点击“确认内容”，在“确认投入吗？放入信箱后无法更改。”提示中选择“确认投入”。
3. 信箱投递口打开，贺卡飞入信箱，投递口随后关闭。
4. 动画成功后，前端向 `POST /api/cards` 提交贺卡。
5. 服务端完成校验并原子落盘，再通过 SSE 向同组推送新增的单张贺卡；重连时补发完整快照。
6. 三维小屋和完整贺卡墙同步更新。

文本字段与卡纸选项：

| 内容 | 可选范围 |
| --- | --- |
| 收件人 | 1–20 字 |
| 主题 | 1–40 字 |
| 正文 | 1–600 字 |
| 署名 | 非匿名时由服务端固定使用当前登录用户名；匿名时不向普通成员公开署名 |
| 纸色 | 暖米白、雪原白、浅麦色、青瓷灰、淡藕粉 |
| 花纹 | 素纸、细线、落雪 |

其他规则：

- 取消确认或动画失败不会创建服务端记录。
- 每次提交带有独立 `clientId`；同一成员在同一组内重复提交相同键会返回首次记录，避免断线重试产生重复贺卡。
- 如果动画已完成但网络提交失败，保持内容不变并再次确认即可重试同步。
- 客户端传入的 `authorName` 不作为身份依据，非匿名卡始终由服务端使用事务内当前用户名署名，避免冒充其他成员。
- 匿名只影响普通成员看到的卡面，管理员仍可核对投稿账号；写卡页会明确说明这一点。
- 公开贺卡墙只展示最新 200 张，三维小屋取前 8 张；管理员历史不受该数量限制。
- 普通成员不能编辑或删除贺卡，管理员可在独立后台撤下所管理分组的贺卡。
- 旧版本保存在 `river-post-cards-v1` 的浏览器本地贺卡不会自动上传到任何分组。

## 新年开放与场景操作

设备本地时间到 **2027-01-01 00:00** 后，售卖窗自动打开，城市后方同时开始持续发射三维烟花。点击小屋或“查看全部”都会打开完整贺卡页，相机不会进入狭窄室内。

烟花位于桥梁和城市建筑的后方、天空前方，使用带深度检测的粒子实现建筑遮挡。普通模式包含火箭上升、爆裂闪光、球形或环形散开、三段拖尾与重力消散；移动端降低粒子数量并收窄发射范围。系统开启“减少动态效果”时只展示两簇静止烟花，不连续发射。

本机提前预览：

```text
http://localhost:4173/?new-year-preview=1
```

开发环境将端口换成 `5173`。该参数只在 `localhost`、`127.0.0.1` 或 `::1` 下生效。

| 操作 | 效果 |
| --- | --- |
| 点击或轻点售卖窗 | 解锁前显示开放时间；解锁后打开贺卡墙 |
| 点击或轻点信箱 | 非投递状态下打开或关闭投递盖 |
| 点击或轻点转盘 | 连续点击加速，停止后平滑减速 |
| 移动鼠标 | 桌面端轻微视差环顾 |
| 单指拖动 | 触屏设备水平环顾 |
| 数字键 `1`、`2`、`3` | 画布获得焦点后依次触发售卖窗、信箱和转盘 |
| `R` | 水平视角复位 |
| 系统“减少动态效果” | 停止环境自动运动、简化贺卡飞行，并将烟花改为静态展示 |

## 后端 API

除登录、注册、短信发码/找回和健康检查外，接口都需要：

```http
Authorization: Bearer <token>
```

| 方法与路径 | 功能 | 成功响应 |
| --- | --- | --- |
| `GET /api/auth-config` | 返回前端人机验证初始化所需的公开参数（`sceneId`、`prefix`）与短信开关 | `200 {smsEnabled, captcha:{enabled, sceneId, prefix}}` |
| `POST /api/sms/send` | 发码 `{purpose, captchaVerifyParam, ...}`：`register` 传 `phone`+`inviteCode`；`reset` 传 `displayName`+`phoneSuffix`；`bind` 传 `phone` 且须登录；`bind_old` 仅发本人已绑手机号且须登录。先验人机验证，再在存储事务内原子限频、校验并预写 `challenge`（绑定 `purpose`、`phoneHash`、`userId`/`sessionHash`），最后按用途专属 `SchemeName` 调阿里云发码并返回 `challengeId` | `200 {sent:true, interval, validMinutes, challengeId, maskedPhone?}`（`reset` 不返回手机号任何数字；`reset` 对账号不存在/未绑定/后四位错统一 403 `RESET_SEND_UNAVAILABLE`） |
| `POST /api/password/reset` | 使用 `{displayName, smsCode, challengeId, password, confirmPassword}` 自助重置密码：challenge 校验 `purpose=reset` 且归属该用户，尝试次数在调服务商前事务内原子预占（单 challenge 上限 5 次，存储失败 fail-closed） | `200 {ok:true}`，全部旧会话失效；账号不存在/未绑定/挑战无效/验证码错统一 403 `RESET_VERIFY_FAILED` |
| `PUT /api/profile/phone` | 登录用户换绑/绑定 `{phone, smsCode, challengeId, currentPassword, oldSmsCode?, oldChallengeId?, totpCode?}`：必须验证当前密码；原已有手机号须再验证原手机号（`bind_old` 挑战绑定当前会话）；启用 TOTP 还须动态码或恢复码；`bind` 挑战绑定当前用户与会话 | 最新会话资料（含 `phoneMasked`）；成功后注销该用户除当前会话外的全部其他会话并写完整审计与 `phoneHistory` |
| `POST /api/register` | 使用 `{inviteCode, displayName, password, confirmPassword, phone, smsCode, challengeId}` 注册：除邀请码外还须原子消费匹配该手机号与 `register` 用途的已验证 challenge，手机号全站唯一绑定并加密存储 | `201 {user, group}`，不返回 token |
| `POST /api/session` | 使用 `{displayName, password}` 登录；多分组时传 `{preAuthToken, groupId}` 选组，启用 TOTP 时同时传 `code` | 完整会话 `{token, user, group, groups, isAdmin, inviteCode, inviteExpiresAt, totpEnabled, cards}`，或 `{mfaRequired:true}` / `{groupSelectionRequired:true}` 与 `preAuthToken` |
| `GET /api/session` | 恢复会话并获取当前邀请码 | `{user, group, inviteCode, inviteExpiresAt, cards}` |
| `DELETE /api/session` | 注销当前 token | `204` |
| `PATCH /api/profile` | 使用 `{displayName}` 修改用户名 | 最新会话资料 |
| `PUT /api/profile/password` | 使用 `{currentPassword, password, confirmPassword}` 改密 | 最新会话资料与轮换后的新 token；全部旧 token 与旧邀请码失效 |
| `POST /api/profile/invite` | 使用 `{currentPassword}` 主动轮换邀请码 | 最新会话资料与新邀请码 |
| `POST /api/admin/groups` | 管理员使用 `{name}` 创建分组并生成独立邀请码 | `201` 最新会话资料及当前分组邀请码 |
| `PUT /api/profile/group` | 使用 `{groupId}` 切换当前会话分组 | 最新会话资料及该用户的全部分组 |
| `POST /api/profile/groups` | 使用 `{inviteCode}` 加入新分组并切换过去 | 最新会话资料及该用户的全部分组 |
| `POST /api/profile/totp` | 使用 `{currentPassword}` 创建临时 TOTP 设置 | `{secret, otpauthUrl}` |
| `PUT /api/profile/totp` | 使用 `{code}` 启用 TOTP | 新 token、最新会话资料及 8 个一次性恢复码 |
| `DELETE /api/profile/totp` | 使用 `{currentPassword, code}` 停用 TOTP，code 可为恢复码 | 新 token 与最新会话资料 |
| `GET /api/cards` | 获取当前分组贺卡 | `{cards}` |
| `POST /api/cards` | 使用 `expectedGroupId` 声明页面当前分组并投递，支持 `clientId` 幂等；配额由独立 `cardCounters` 计数（不依赖会归档的 `auditLog`）：个人每日 50 张、单组每日 200 张、个人每分钟 5 张、组每分钟 30 张；单组活跃卡默认最多 1500 张（环境变量 `CARD_GROUP_ACTIVE_MAX` 可调） | `201 {card,groupId}`；重复键为 `200`，同键异载荷为 `409`，分组漂移为 `409 GROUP_CONTEXT_CHANGED`，超配额 `429 CARD_QUOTA_EXCEEDED`/`CARD_STORAGE_QUOTA` |
| `GET /api/admin/groups` | 管理员列出有效组与墓碑组及成员、贺卡数量 | `{groups,deletedGroups}` |
| `PATCH /api/admin/groups` | 使用 `{groupId,name}` 修改分组名称 | `{renamed:true,group}` |
| `DELETE /api/admin/groups` | 使用 `{groupId,confirmName}` 软删除分组并保留墓碑历史 | `{deleted:true,groupId}`；唯一有效分组及仍有单组成员时拒绝 |
| `GET /api/admin/group?groupId=...` | 读取指定有效组或墓碑组的成员、贺卡分页、邀请分页和审计分页；可选 `cardsOffset`/`cardsLimit`、`auditOffset`/`auditLimit`、`auditEvent`、`invitationsOffset`/`invitationsLimit`（limit 默认 100、最大 500） | `{group,members,cards,cardsTotal,cardsArchivedTotal,invitations,invitationsTotal,audit,auditTotal,auditArchivedTotal}` |
| `GET /api/admin/archive?groupId=...` | 管理员游标分页查询历史归档（MySQL 查归档表；本地文件模式查 `archive-cards.ndjson`/`archive-audit.ndjson`）；参数 `type=cards|audit`（默认 audit）、`limit`（默认 50、最大 100）、`cursor`（上一页返回的 `nextCursor`） | `{items,nextCursor,total}`；不读快照、不抢全局写锁 |
| `DELETE /api/admin/members` | 使用 `{userId,groupId}` 将成员移出分组 | `{removed:true}`；不能移除唯一分组 |
| `PUT /api/admin/users/password` | 使用 `{userId,password,confirmPassword}` 重置成员密码 | `{reset:true}`；清除其会话与 TOTP |
| `DELETE /api/admin/users/phone` | 管理员使用 `{userId,confirmName}` 清除成员手机号绑定（用于号码丢失、号码回收或被恶意换绑后的恢复） | `{removed:true}`（未绑定则 `{removed:false}`）；作废相关未完成短信挑战并写 `phone_unbind` 审计 |
| `DELETE /api/admin/users` | 使用 `{userId,confirmName}` 删除账号 | `{deleted:true}`；贺卡作者快照保留 |
| `POST /api/admin/invites` | 使用 `{userId,groupId}` 轮换该成员在指定组的邀请码 | `{inviteCode,inviteExpiresAt}` |
| `DELETE /api/admin/cards` | 管理员使用 `{cardId,groupId}` 软删除指定分组贺卡，保留作者与撤卡人 | `{deleted:true,cardId,groupId}`；非管理员为 `403` |
| `GET /api/admin/audit` | 可选一个 `cardId/groupId/userId` 参数，核查操作审计 | `{audit}`；普通用户及无凭证请求被拒绝 |
| `GET /api/events` | 订阅当前分组 SSE | 含初始快照的 `ready`、单卡增量的 `card`、撤卡 `cardDeleted` 事件 |
| `GET /api/health` | 存活与就绪检查 | 就绪时 `{ok:true}`；静态产物缺失或近期持久化失败时为 `503` |

SSE 使用带有鉴权头的 `fetch` 流读取。连接建立后服务端发送含贺卡快照的 `ready` 和心跳；新贺卡落盘后发送 `card`，撤卡后发送 `cardDeleted`，跨实例同步每 2.5 秒发送一次有变化的完整快照。前端断线后每 2.5 秒重试并补取完整快照，快照替换旧列表以避免复活已撤下的贺卡或混入其他分组。

公开贺卡结构：

```js
{
  id,
  createdAt,
  recipient,
  subject,
  body,
  anonymous,
  authorName,       // 仅非匿名卡存在
  paper: {
    color,
    colorName,
    pattern,        // plain / lines / snow
    patternName
  }
}
```

错误响应统一为：

```js
{
  error: {
    code,
    message
  }
}
```

服务端执行字段长度、类型、密码强度、卡纸白名单、请求体大小和会话校验。用户密码、已使用邀请码与原始 token 不会出现在 API 响应中。

## 数据保存与部署

默认数据文件：

```text
bridge/data/river-post.json
```

文件包含分组、成员、会话、贺卡、邀请历史、独立幂等记录和追加式 `auditLog`。当前数据版本为 4，旧 v4 数据会自动补齐空审计集合；每个成员记录自己的用户名、分组归属、版本化 KDF 密码哈希和当前邀请码（含过期时间）。启动时自动迁移旧版本：v1 先转为 v2（成员沿用 v1 原有 salt 与密码哈希，因此同组成员在各自重置密码前可能共享同一密码，需用 `npm run users -- password` 逐人重置），再经 v3 迁移到 v4；v2/v3 也直接迁移到 v4。迁移会生成全局唯一邀请码、补齐有效期和 KDF 元数据，并保留原有 ID、有效会话、贺卡及可恢复的幂等关系。邀请历史单独保存使用记录与邀请码哈希。

**v1/v2 迁移冲突提示**：v2 允许不同分组存在相同规范化用户名，而 v3 及后续版本要求用户名全站唯一。如果旧数据中存在跨组同名用户，启动时的迁移预检会失败并列出冲突的用户 ID、姓名和分组，不会覆盖或清空原数据文件。迁移前请先备份数据文件，在旧版本中为冲突用户改成互不相同的用户名后再启动；任何迁移或结构校验失败都会阻止启动，不会被静默覆盖。

写入在进程内串行执行，通过“临时文件 + rename”原子替换；落盘成功后才会更新内存状态和发送实时事件。存储层同时维护数据目录写锁文件：当另一个 Node 进程或仍在运行的服务占用同一数据文件时，后启动的实例或离线 CLI 会拒绝写入/退出，避免旧快照覆盖在线数据或复活已撤销会话。

- 数据目录和文件的权限会在启动时检查并收紧为仅当前用户可访问（目录 `0700`、文件 `0600`）。
- 请备份 `data/river-post.json`（离线备份，或连同锁状态一致的快照），并为该目录设置持久磁盘；备份文件不要放在 Vite 可服务目录或提交进版本库（`.gitignore` 已忽略 `*.bak`、`*.orig`、锁与临时文件）。
- 当前存储实现按单写者设计，不要让多个实例同时写同一个 `river-post.json`；锁文件用于提前拦截误启动，不能替代单实例部署约束。
- 重启后已有分组、有效会话和贺卡会重新加载。损坏或结构无效的数据文件会阻止启动，不会被静默覆盖。

### HTTPS 反向代理、安全头与 HSTS 边界

Node 服务本身只提供 HTTP，默认绑定 `127.0.0.1`。公网部署的安全边界划分如下：

1. **TLS 与网络隔离**：HTTPS 证书、TLS 版本和加密套件由反向代理（nginx、Caddy 等）终止；Node 只监听 `127.0.0.1`（或仅限受信回源的内网地址）。防火墙/安全组必须阻断外部对源站端口的直接连接，防止绕过代理上的限流、TLS 与访问控制（S-09/S-08 的残余风险主要靠入口隔离与边缘限流控制）。
2. **同源转发与路径语义**：代理把静态请求与 `/api` 转发到同一个 Node 服务（同源，无跨域 CORS）。转发路径应与后端路由语义一致：避免对 `/api` 做会改变匹配规则的二次解码/改写；若代理只做字面 `/api/` 限流，应同时拒绝或规范化编码分隔符等异常 API 路径，防止绕过代理层限流规则。只有部署在受信 HTTPS 反向代理后时才设置 `TRUST_PROXY=1`：此时 `clientIp()` 取 `X-Forwarded-For` 中**最右一个合法 IP**（阿里云 FC 网关实测会把真实访客 IP 追加在 XFF 最右，客户端自填的左侧 XFF 或 `X-Real-IP` 不会被采信），且 TCP 层的单 `remoteAddress` 连接数上限不再按网关 IP 误限全站；同时应用接受代理传入的 `X-Forwarded-Proto`。默认及源站直连时必须保持未设置，应用会忽略客户端伪造的转发头。
3. **SSE 长连接**：`/api/events` 是长连接。代理需关闭响应缓冲、放宽读取超时并转发心跳（服务端每 20 秒发送一次心跳）。应用响应已带 `X-Accel-Buffering: no` 和 `Cache-Control: no-cache, no-transform`。
4. **安全响应头分工**：应用已为 Node 提供的 API、SSE 和静态响应设置 CSP、`frame-ancestors`/`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`、COOP/CORP 与 `X-Content-Type-Options: nosniff`，API 另设 `Cache-Control: no-store`。**注意**：GitHub Pages 不会下发自定义 HTTP `X-Frame-Options` 或 CSP 响应头，也不支持 `<meta>` 中的 `frame-ancestors`；因此 Pages 托管的前端通过首行引入的 `src/auth/frameGuard.js` 在被 iframe 嵌入时替换警告页并终止后续脚本执行（防点击劫持缓解），仓库同时附带 `public/_headers` 供支持 `_headers` 的 CDN/Pages 自动下发 `X-Frame-Options: DENY` 与 `frame-ancestors 'none'`。正式上线如需 HTTP 级 `frame-ancestors` 硬防护，建议把 Pages 前端放到支持自定义响应头的 CDN/Pages（并接自定义域名）。反代可以统一复核这些头，避免重复设置造成继承或覆盖差异。
5. **HSTS 边界**：`Strict-Transport-Security` 由 HTTPS 反代下发，浏览器会忽略 HTTP 响应中的 HSTS，IP 字面量地址（如 `127.0.0.1` 或服务器公网 IP）也不适用 HSTS 升级。必须在 HTTPS 证书、跳转和子域名全部验证无误后再启用 HSTS（`max-age` 逐步调大，谨慎加 `includeSubDomains`），不要在仅 HTTP 的内网环境依赖 HSTS。

nginx HTTPS 反向代理参考片段：

```nginx
server {
    listen 443 ssl;
    server_name bridge.example.com;
    # ssl_certificate / ssl_certificate_key 按实际证书配置

    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy no-referrer always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
    # 确认 HTTPS 全站可用后再取消下一行注释：
    # add_header Strict-Transport-Security "max-age=31536000" always;

    location / {
        proxy_pass http://127.0.0.1:4173;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    location = /api/events {
        proxy_pass http://127.0.0.1:4173;
        proxy_set_header Host $host;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }
}
```

## 目录结构

```text
bridge/
├── index.html
├── package.json
├── package-lock.json
├── vite.config.js               # Vite 构建、回环监听、fs.deny 和 /api 代理
├── server.js                    # 注册、会话、个人资料、贺卡、SSE 和静态服务
├── server/
│   ├── store.js                 # 密码、邀请码、数据校验、迁移与原子持久化
│   └── totp.js                  # TOTP 密钥加解密、动态码校验和恢复码生成
├── scripts/
│   ├── dev.js                   # 默认回环同时启动并管理 API 与 Vite，处理退出信号清理
│   ├── users.js                 # 离线添加、重置密码、查看和移除预登记用户
│   ├── deploy-fc.js             # 创建或更新 FC 生产函数、HTTPS 触发器和独立 RDS 数据库
│   ├── admin-fc.js              # 调用无公网触发器的管理函数，执行迁移和测试组清理
│   └── admin-handler.js         # 管理函数内部的种子测试、测试组清理和迁移逻辑
├── public/
│   └── assets/
│       ├── sky.webp
│       ├── fonts/montserrat-latin.woff2  # 本地菜单字体
│       ├── qq-contact.jpg         # 找回信息页的管理员二维码
│       └── textures/            # 木材、骨料、旧金属 PBR 贴图
├── src/
│   ├── main.js                  # 场景、登录状态、投递和实时记录的总入口
│   ├── config.js
│   ├── style.css
│   ├── auth/
│   │   ├── login.js             # 登录、邀请注册与页面切换
│   │   ├── login.css            # 游戏风格登录、注册面板和响应式样式
│   │   ├── profile.js           # 个人中心、邀请码、改名和改密
│   │   ├── profile.css          # 个人中心布局与交互状态
│   │   ├── admin.js             # 独立管理员后台及操作确认
│   │   ├── admin.css            # 管理后台布局与移动端样式
│   │   ├── password.js          # 前端密码规则与邀请码格式化
│   │   └── session.js           # API、会话恢复、资料更新、SSE 与断线重连
│   ├── cards/
│   │   ├── composer.js          # 编辑、选纸、预览与最终确认
│   │   ├── cardLibrary.js       # 完整只读贺卡墙
│   │   ├── cardStore.js         # 前端共享纸色和花纹配置
│   │   ├── cards.css
│   │   ├── corkTexture.js
│   │   └── newYear.js
│   └── scene/
│       ├── landmarks.js         # 大桥、城市和车辆
│       ├── promenade.js         # 步道、积雪、护栏、长椅和树木
│       ├── kiosk.js             # 小邮局、信箱与投递口
│       ├── cardDelivery.js      # 卡面纹理与飞行动画
│       ├── cardWall.js          # 小屋内最近 8 张贺卡
│       ├── playground.js        # 转盘和秋千
│       ├── effects.js           # 河面、天空、雾气和飘雪
│       ├── fireworks.js         # 跨年烟花粒子、拖尾与静态降级
│       └── details.js           # 环境光、接触阴影和积水反射
├── data/
│   └── river-post.json          # 运行时生成的持久数据
└── dist/                        # 生产静态文件
```

`node_modules/`、`dist/`、运行数据、`.env*`（不含 `.env.example`）、`*.bak`/`*.orig` 备份以及锁文件和临时文件均已加入 `.gitignore`。审计报告不会由生产服务提供，开发模式下也被 `server.fs.deny` 拒绝；四份 `AUDIT_*.md` 和 `SECURITY_AUDIT_*.md` 报告已加入 `.gitignore`，不会纳入公开提交。分享仓库或归档发布包前仍应检查真实数据和历史 secret。

## 主要修改入口

| 需求 | 文件 |
| --- | --- |
| 登录、注册、找回信息页与页面切换 | `src/auth/login.js` |
| 登录、注册布局与移动端 | `src/auth/login.css` |
| 个人中心、邀请码、改名和改密 | `src/auth/profile.js`、`src/auth/profile.css` |
| 分组、成员、邀请码和贺卡管理后台 | `src/auth/admin.js`、`src/auth/admin.css` |
| 密码规则与邀请码格式化 | `src/auth/password.js` |
| 会话恢复、资料更新、实时事件、重连 | `src/auth/session.js` |
| 登录状态和场景入口联动 | `src/main.js` |
| 密码、邀请码、token、API 校验 | `server.js`、`server/store.js` |
| 添加、重置密码、查看、移除用户与邀请溯源 | `scripts/users.js` |
| 贺卡持久化、幂等、分组隔离 | `server.js` |
| 编辑和最终确认 | `src/cards/composer.js` |
| 完整贺卡墙 | `src/cards/cardLibrary.js`、`src/cards/cards.css` |
| 纸色和花纹选项 | `src/cards/cardStore.js`、`server.js` |
| 三维贺卡纹理与飞行 | `src/scene/cardDelivery.js` |
| 小屋内贺卡展示 | `src/scene/cardWall.js` |
| 午夜解锁 | `src/cards/newYear.js`、`src/scene/kiosk.js` |
| 跨年烟花与移动端适配 | `src/scene/fireworks.js`、`src/main.js` |

## 检查与验收

语法检查和生产构建：

```bash
node --check server.js
node --check server/store.js
node --check server/totp.js
node --check scripts/dev.js
node --check scripts/users.js
node --check scripts/deploy-fc.js
node --check scripts/admin-fc.js
node --check scripts/admin-handler.js
node --check src/main.js
node --check src/auth/login.js
node --check src/auth/profile.js
node --check src/auth/admin.js
node --check src/auth/password.js
node --check src/auth/session.js
node --check src/cards/composer.js
node --check src/cards/cardLibrary.js
node --check src/scene/fireworks.js
npm run build
```

建议至少检查以下真实流程：

1. 已有用户使用原用户名和密码登录；新用户通过注册页四个必填项加入邀请人的分组，成功后返回登录页且不签发 token。
2. 弱密码、密码不一致、无效邀请码和用户名重名均被拒绝；邀请码成功使用后轮换，重复使用或并发抢用只能成功一次，其他分组邀请码不受影响。
3. 个人中心能获取最新邀请码；改名经过二次确认并拒绝全站重名，取消不会修改；改密验证原密码、轮换邀请码并使全部旧 token 失效（本机自动换用新 token 保持登录，其他设备退出）。找回信息页显示管理员联系方式和二维码。
4. 离线 `trace`（不传 `--code`）能查询邀请关系；`password` 子命令能为成员重置独立密码（含 v1 继承共享密码的账号）；改名或移除成员后仍可溯源。
5. 两个不同浏览器或设备进入同组，一端投递后另一端实时出现相同贺卡和署名；匿名卡对普通成员不显示真实作者，其他分组看不到该卡。
6. 连续确认、网络重试和服务重启不会产生重复或丢失记录；刷新后恢复会话，退出后组内记录保留。
7. 默认地址按时间锁定；`?new-year-preview=1` 可在本机提前打开贺卡墙并启动烟花，检查桥梁与城市遮挡效果。
8. 超过 8 张时，三维小屋展示最新 8 张，完整页展示本组全部记录。
9. 手机竖屏、软键盘和“减少动态效果”开启时，注册、登录、个人中心、编辑、确认和投递仍可完成。
10. 启用 TOTP 后旧会话失效；密码正确但未提供动态码不会创建正式会话；错误动态码、重放的动态码和已使用恢复码均被拒绝；停用后恢复普通密码登录。
11. 同一用户使用两个不同邀请码加入两个分组，登录选组和个人中心切换后只显示当前分组贺卡；非管理员撤卡被拒绝，管理员零点前查看并撤卡成功，匿名卡真实作者仅管理员可见。
12. 管理员创建新分组后自动成为成员并获得独立邀请码，其他用户可用该码注册到正确分组；非管理员创建分组被拒绝，重复分组名和已轮换邀请码均被拒绝。
13. 普通用户没有管理后台入口，所有 `/api/admin/*` 请求仍由后端鉴权，角色修改接口返回 405。管理员可完成分组改名和软删除、邀请码轮换、密码重置、成员移出与账号删除、作者核对及软撤卡；删除当前分组后管理员进入其剩余有效分组，墓碑历史仍可读，最后管理员和唯一有效分组保护有效。
14. 默认甲、当前乙的用户改密、启用或停用 TOTP 后仍在乙组，轮换的是乙组邀请码。一个标签页切组后，其他标签页的旧分组提交返回 `GROUP_CONTEXT_CHANGED` 或因广播失效，不会误投；切换分组会清理旧的重试状态，SSE 断线立即刷新会话。
15. 写卡页没有自定义署名输入，伪造 `authorName` 无效。第 201 张不会从管理员历史中消失，撤卡和删组后仍可核对作者账号与操作人，审计可按卡、分组或用户查询；重复异常请求和超过发卡限流返回 `429`。

构建时 Three.js 核心分包可能出现超过 500 kB 的 Vite 提示；这是体积提示，不是构建错误。
