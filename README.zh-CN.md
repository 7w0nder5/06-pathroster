# PathRoster · 检查交付目录有没有漏文件、混入新文件或改动内容

发送发布目录前，先记下每个普通文件的相对路径、字节数和 SHA-256 摘要。接收方拿到目录后，用同一份清单核对。清单不记录权限和时间戳，也不含签名，请通过可信渠道传递。

[English](README.md)

## 用仓库自带的源码试一次

准备 Node.js 20 或更高版本，在项目根目录运行下面两条命令。第一条把清单写到被扫描的 `src` 目录外，第二条用它核对源码。

```sh
node ./src/cli.js create ./src --output ./src.pathroster.json
node ./src/cli.js verify ./src --manifest ./src.pathroster.json
```

未改动源码时，第二条命令会输出下面的结果。再次创建清单请换一个输出文件名，已有文件不会被覆盖。

```json
{"missing":[],"unexpected":[],"modified":[]}
```

从仓库安装后，可用 `pathroster` 可执行程序替代 `node ./src/cli.js`。CLI 还提供 `pathroster --help` 和 `pathroster --version`。

完整命令面如下：

```text
pathroster create <root> --output <manifest.json>
pathroster verify <root> --manifest <manifest.json>
pathroster --help
pathroster --version
```

## 只有内容发生变化时

在临时副本中创建清单，把某个文件中的一个 ASCII 字母换成另一个，文件大小保持不变。复核时它仍会列入 `modified`。让接收方另行取得可信清单。

运行 `npm run demo` 可在系统临时目录中安全复现：脚本创建并成功核验一个单文件发布目录，再做等长修改，要求核验以 `1` 退出并输出精确的 `modified` 结果。测试套件也会执行同一流程。

[目录扫描](src/scan.js) · [清单格式](src/manifest.js) · [边界测试](tests/boundaries.test.js)

## 清单格式

```json
{
  "schemaVersion": 1,
  "hashAlgorithm": "sha256",
  "files": [
    {
      "path": "empty.txt",
      "size": 0,
      "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    }
  ]
}
```

顶层只允许 `schemaVersion`、`hashAlgorithm`、`files`，前两个字段的固定值为精确的 JSON 数字词法 `1` 和字符串 `"sha256"`。每个文件项只允许 `path`、`size`、`sha256`：

- `path` 是保留原名称、以 `/` 分隔的相对路径，并且必须能无损完成 UTF-8 往返；不转换大小写，也不做 Unicode 归一化。
- `size` 是非负的 JavaScript 安全整数，必须写成不带小数或指数部分的无符号十进制整数词法。
- `sha256` 是恰好 64 位的小写十六进制字符串。

绝对路径、反斜杠、NUL 字符、空路径段、`.` 路径段、`..` 路径段、重复路径、额外字段以及 JSON 任意对象中的重复成员名都会被拒绝。对象成员顺序不影响输入语义；生成器按上文列出的顺序写出顶层字段和文件项字段。`files` 数组必须按 `path` 的 UTF-8 字节严格递增，等价于 `Buffer.compare(Buffer.from(path, "utf8"))`；未排序的清单会被拒绝。

生成的清单使用两空格缩进、LF 换行，并以一个 LF 结尾。

统一大小上限为 `16,777,216` 字节（16 MiB），不是字符数。`create` 会计算序列化后的 UTF-8 字节数，超限时在创建目标文件或临时文件前失败，因此每份成功生成的清单都能进入 `verify` 的读取流程。超限的输入文件会按原始文件字节数在 UTF-8 和 JSON 校验前被拒绝。

## 目录树规则

- 只遍历普通目录，只计算普通文件的哈希。
- 观察到的符号链接、目录链接和特殊节点会被拒绝而不会被记录；扫描器不会主动遍历这些节点。
- 根目录中名称严格为 `.git` 的直接子项是唯一固定排除项。忽略文件、匹配模式或命令行参数都不能改变扫描范围。
- 每个文件系统名称段都必须能够无损地完成 UTF-8 往返；名称会被保留，不做 Unicode 归一化。
- SHA-256 从文件流计算，同一目录最多同时计算四个普通文件。PathRoster 会等待当前批次全部文件结束、保持路径顺序，并在扫描期间复核节点类型、大小和修改状态；发现变化即失败。
- `create` 和 `verify` 使用的清单都必须位于扫描根目录之外。
- 输入清单必须是普通文件，不能是符号链接。创建操作绝不覆盖已有输出：它先同步同目录下的私有临时文件，再用硬链接发布；如果该发布机制不可用，操作直接失败，不采用替换式降级方案。
- 目标硬链接一旦存在即完成发布。首次清理临时链接失败后，PathRoster 会再尝试一次；两次均失败时，`create` 仍报告成功，并留下包含完整清单的隐藏 `.pathroster-*.tmp` 链接。进程或机器故障也可能留下临时文件；除非正式目标已经发布，否则该文件可能不完整。

核验期间，PathRoster 不会调用写入、删除或修复目标节点的操作。读取仍可能使文件系统更新访问时间元数据；PathRoster 既不记录也不核验该元数据。

## 退出码与输出

| 结果 | 退出码 | 标准输出 |
| --- | ---: | --- |
| 创建成功 | `0` | `{"fileCount":N}\n` |
| 核验一致 | `0` | 三个数组均为空的 JSON 结果 |
| 核验发现缺失、新增或修改的路径 | `1` | 包含对应路径的 JSON 结果 |
| 帮助或版本命令成功 | `0` | 用法文本或 `0.1.0\n` |
| 调用、I/O、清单、路径、节点或扫描变化错误 | `2` | 空 |

三个核验数组中的路径使用与清单文件项相同的 UTF-8 字节排序。错误写入标准错误，以 `pathroster: ` 开头并以 LF 结尾。

## 安全边界

PathRoster 将普通文件的原始字节与一份受信的外置清单比较。这种比较不能证明作者身份、来源、代码安全或不含恶意内容。如果同一方能够同时修改目录树和清单，修改后的两者仍可能通过核验。受信清单应通过根目录之外的独立渠道固定和分发。

扫描期间的复核可减少意外竞态造成的歧义，但不会把 PathRoster 变成针对恶意并发文件系统的沙箱，也不会使成功扫描成为目录树的原子快照。结果反映各个条目被读取和复核时的状态。清单输入使用一个预分配的有界缓冲区，读取期间发现身份、大小或时间状态变化会拒绝继续。清单和诊断信息可能暴露路径、大小及内容哈希。完整边界和漏洞报告方式见 [SECURITY.md](SECURITY.md)。

## 相对同类工具的有意窄化

[go-mtree](https://github.com/vbatts/go-mtree) 提供更完整的 mtree 格式和库能力，包括可选元数据关键字、多种摘要、扩展属性和 tar 归档工作流。[DirGuard](https://github.com/wyn-cmd/dirguard) 支持可选哈希算法、忽略规则、链接与特殊节点记录、元数据比较、清单对比和增量更新。

PathRoster 不复刻这些能力。`0.1` 版本只处理普通文件字节、固定 SHA-256、一种 JSON 模式、一个根目录级 `.git` 排除项和完整重扫。它不提供签名、Git 历史集成、权限或所有者记录、清单内时间戳、链接目标记录、缓存、监控、自动更新，也不通过标准输入或标准输出读写清单。

## 开发验证

```sh
npm test
npm run test:coverage:gate
npm run check
npm run test:package
npm pack --dry-run
```

本仓库使用 [MIT License](LICENSE)，版本记录见 [CHANGELOG.md](CHANGELOG.md)。


---

[全部项目](https://github.com/7w0nder5)　·　[持续集成](https://github.com/7w0nder5/06-pathroster/actions)
