# box3-ac-patch

本仓库仅供学习、研究参考。是否使用、如何使用均为个人行为，作者不对任何直接或间接损失承担责任。

BOX Local Engine（v0.2.0 / v0.3.0）反外挂补丁。用 **compose overlay + bind-mount** 盖住镜像里的 JS 文件，不改数据卷。

引擎升级会换镜像、覆盖 `compose.yml`，但只要再跑一次 `apply.sh`，补丁会重新挂上去。

## 拦什么

客户端 `input.bodies` 可以提交**别人的刚体**位置。LoliBox KillAura 会改其他玩家的 `px/py/pz` 再打进这个字段，全图人被拽走。

补丁：

1. `net-tick.js`：同伴位置校正仍按 0.25 权重叠进去（延迟、对向跑步、瞬间穿模容错）。超过 15 格或包含非有限数值的同伴校正丢弃，自己的权威校正保留。
2. `net-server-controller.js`：提前丢弃超过 15 格的其他玩家位置校正及非法数值，只记录诊断日志，同一连接最多每 30 秒一条。不再因位置偏差自动踢人、累计处罚或封 IP，避免延迟、击退、传送和共用公网 IP 造成误罚。既有手动/身份系统封禁不变。

不限制自己的移动速度。

日志（容器内 / 宿主机）：

- `/opt/box3-engine/apps/local-engine/data/loki-cheaters.jsonl`
- `/opt/box3-engine/apps/local-engine/data/loki-ban-ips.txt`

## 安装 / 升级引擎后重打

在引擎机上：

```sh
git clone https://github.com/Ink-Stained-Clouds/box3-ac-patch.git
cd box3-ac-patch
chmod +x apply.sh
./apply.sh /opt/box3-engine
```

已经 clone 过的：

```sh
cd box3-ac-patch && git pull && ./apply.sh /opt/box3-engine
```

`apply.sh` 会：

- 把 `files/`（含 `play-cover-slim.cjs`）拷到 `$ENGINE_ROOT/patches/`
- 写入 `compose.ac.yml`（不改你的地图/postgres）
- 在 `.env` 里加上 `COMPOSE_FILE=compose.yml:compose.ac.yml`
- `docker compose up -d creator play player-auth-portal`

不要用 `docker compose down -v`。

## 引擎大版本升级

镜像里这两个路径如果变了，bind-mount 会挂空：

- `.../@box/schema/build/net/net-tick.js`
- `.../dist/src/net/net-server-controller.js`

这时用 `diffs/` 里的 unified diff 对着新源码重打：

```sh
patch -p1 < diffs/net-tick.js.diff
patch -p1 < diffs/net-server-controller.js.diff
```

冲突就按 `diffs/` 里的逻辑手工移植：只收自己的 body；发现改别人坐标就踢。

## 运行时看门狗

`apply.sh` 会装一个 root cron（每 10 分钟）跑 `patches/runtime-watchdog.sh`：

- 父进程不是 `launcher.js` 的 `launch.js --useProdBundle`（启动器重启后遗留的孤儿游戏服）直接杀掉。引擎的空闲回收（`BOX_RUNTIME_IDLE_TIMEOUT_MS`）看不到这类进程。
- 运行超过 6 小时且 CPU ≥ 40% 的游戏服只记 WARN，不杀。这种通常是连接数没归零、空闲回收不触发，堆多了会把 play 的 CPU 吃满，`createSession` 超时，玩家卡在 99%。
- 日志：`/var/log/box3-runtime-watchdog.log`，也写 syslog（tag `box3-watchdog`）。手动预览：`runtime-watchdog.sh --dry-run`。

## 目录

```
files/     当前可挂载的完整补丁文件（AC + play-cover-slim.cjs + box-resource-cache-worker.js）
diffs/     相对原版的 unified diff，方便移植
compose.ac.yml
apply.sh
portal/    48080 入口：左侧导航跳到 33121/33127（整页，无 iframe），登录走 /auth。服务器跑 PUBLIC_IP=<公网IP> portal/deploy.sh
```
