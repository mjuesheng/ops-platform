# proc_watch 使用说明（mysql 进程持续监控）

## 一、这个工具是干什么的

一句话：**在这台机器上持续盯着——有没有 `mysql` 进程冒出来；有，就把「什么时间、是哪个进程、完整命令行」记到日志里。**

- 后台常驻，默认每 **1 秒** 扫一次本机进程；
- 平时（没有 `mysql` 进程）**什么都不输出，静默**；
- 一旦出现，就把带时间戳的记录追加进日志，**持续记录、不自动退出**；
- 后台运行，**不占用前台终端**。

典型场景：想确认某台机器上 `mysql` 会不会在某个时刻自己起来 / 被拉起（某服务、某个操作触发它启动）。本工具就是探针，**出现即留痕**。

## 二、判定口径（重要）

只认「**可执行文件名精确等于 `mysql`**」的进程。

- 只看进程名，**不看命令行里是否含 "mysql" 字符串**；
- `mysqld`、`mysqld_safe`、`mariadb` 等**都不算**命中（按需求只盯 `mysql`）；
- 监控脚本自身、`grep mysql` 等辅助进程也不会被误判。

> 为什么不用 `ps aux | grep mysql | grep -v grep`？
> 那条命令按「整行文本里出现 mysql」匹配，会把命令行里含 mysql 字样的**无关进程**（比如名字带 mysql 的脚本、路径 `/opt/mysql/...`）也算成命中；`grep -v grep` 只能挡 `grep` 自己，挡不住这类误报。本工具改为直接读 `/proc/<pid>/comm` 按进程名精确判断，从根上排除误报，且**不依赖 `ps`/`grep` 命令是否存在**——装了 Python 就能跑。

## 三、前置条件

- 目标机上装了 **Python 3**（绝大多数系统自带 `python3`）。
- 把脚本 `proc_watch.py` 拷到目标机任意目录即可，例如 `/root/`。

## 四、快速开始

假设脚本已放到 `/root/proc_watch.py`，先 `cd` 到脚本所在目录：

```bash
cd /root
```

### 1. 后台启动监控

```bash
python3 proc_watch.py start
```

启动成功会打印类似：

```
已在后台启动监控，pid=12345
  输出：/root/report/log/proc_watch.out
  命中记录：/root/report/log/proc_watch.jsonl
  查看状态：/usr/bin/python3 proc_watch.py status --log-dir /root/report/log
  停止：    /usr/bin/python3 proc_watch.py stop --log-dir /root/report/log
```

启动后**终端立即返回**，监控在后台跑，关掉终端也不受影响。

### 2. 查看运行状态与命中统计

```bash
python3 proc_watch.py status
```

- 运行中会显示 `运行中：pid=xxx`；
- 并显示累计命中次数，以及最近命中的文本（末 20 行）；
- 若一直没命中，会显示「尚无命中记录（监控期间未观察到 mysql 进程）」。

### 3. 停止监控

```bash
python3 proc_watch.py stop
```

会先发 `SIGTERM` 正常退出，若 2 秒内没退则 `SIGKILL` 强杀，最后删除 pid 文件。

## 五、常用参数

| 参数 | 说明 | 默认 |
|------|------|------|
| `--interval N` | 轮询间隔（秒），可传小数如 `0.5` | `1` |
| `--log-dir DIR` | 日志目录 | 脚本同级 `./report/log` |

示例：

```bash
# 每 0.5 秒扫一次
python3 proc_watch.py start --interval 0.5

# 日志改到 /var/log/mywatch
python3 proc_watch.py start --log-dir /var/log/mywatch
```

> ⚠️ 用了 `--log-dir` 后，后续的 `status` / `stop` 也必须带上**同一个** `--log-dir`，否则它们找不到 pid 文件、无法定位到正在跑的进程：
>
> ```bash
> python3 proc_watch.py status --log-dir /var/log/mywatch
> python3 proc_watch.py stop   --log-dir /var/log/mywatch
> ```

## 六、日志目录与文件

默认在**脚本同级目录下的 `report/log/`**，共 4 个文件，均以 `proc_watch` 开头：

| 文件 | 内容 |
|------|------|
| `report/log/proc_watch.jsonl` | **命中记录**，每行一条 JSON（时间戳 + 命中条数 + 进程详情），供机器读取 |
| `report/log/proc_watch.log` | **命中记录**，同样内容的人类可读文本块，供直接查看 |
| `report/log/proc_watch.out` | 监控进程自身的 stdout/stderr（启动、报错信息），排查脚本自身问题用 |
| `report/log/proc_watch.pid` | 后台进程的 pid，`stop` 就是读它来停 |

以脚本放在 `/root` 为例：

```
/root/report/log/proc_watch.jsonl
/root/report/log/proc_watch.log
/root/report/log/proc_watch.out
/root/report/log/proc_watch.pid
```

### 日志内容长什么样

`proc_watch.log`（人类可读）：

```
===== 2026-10-13 11:29:40  命中 mysql 进程 1 条 =====
pid=487053 comm=mysql /usr/bin/mysql -uroot -p*** -e "show status"
```

`proc_watch.jsonl`（每行一条 JSON）：

```json
{"ts": "2026-10-13 11:29:40", "match_count": 1, "output": ["pid=487053 comm=mysql /usr/bin/mysql -uroot -p*** -e \"show status\""]}
```

### 查看日志的常用命令

```bash
# 实时跟踪命中记录
tail -f report/log/proc_watch.log

# 看脚本自身输出/报错
tail -f report/log/proc_watch.out

# 统计累计命中条数
wc -l report/log/proc_watch.jsonl
```

## 七、排查 / 兜底

**Q：`stop` 没停掉怎么办？**

`stop` 依赖 `report/log/proc_watch.pid`。若该文件丢失或与实际进程不符，可手动定位并杀掉：

```bash
ps aux | grep proc_watch | grep -v grep    # 找到 pid（形如第一列的数字）
kill <那个pid>                              # 一般即可停止
kill -9 <那个pid>                           # 仍不停再强杀
```

**Q：`status` 显示"未运行"，但我感觉还在跑？**

多半是用了 `--log-dir` 却忘了在 `status` 上带同样的 `--log-dir`，导致 pid 文件路径不一致。补上参数再查。

**Q：确认脚本真的在工作？**

可以在机器上临时起一个名为 `mysql` 的进程观察是否被记录，例如：

```bash
cp /bin/sleep /tmp/mysql && /tmp/mysql 60 &
python3 proc_watch.py status      # 应看到命中 comm=mysql
kill %1; rm -f /tmp/mysql              # 验证完清理掉
```

## 八、命令速查

```bash
cd <脚本所在目录>

python3 proc_watch.py start                 # 后台启动（默认每秒一次）
python3 proc_watch.py start --interval 0.5  # 指定间隔
python3 proc_watch.py status                # 查看状态与命中统计
python3 proc_watch.py stop                  # 停止后台监控

tail -f report/log/proc_watch.log                # 实时看命中记录
```
