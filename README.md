# Infinite-Canvas

在无限画布上连接提示词、图片、视频和生成节点，用对话搭建、修改或整理工作流。项目提供普通画布和智能画布，可连接本地或局域网中的 ComfyUI，也可接入 API、ModelScope 等服务。

## 快速开始

在 GitHub 点 **Code → Download ZIP** 并解压，或克隆本仓库。

| 系统 | 启动方式 |
| --- | --- |
| Windows | 双击 `run.bat`。如果提示缺少依赖，先运行 `安装依赖.bat`。GitHub 源码包可能缺少部分 Python 扩展，遇到依赖问题时请保持网络连接。 |
| macOS | 准备 Python 3.10 或更高版本，在项目目录运行 `bash mac-安装依赖.sh`，再运行 `bash mac-启动服务.sh`。若想用启动器，先运行 `chmod +x mac-启动服务.command`，再右键点「打开」。 |

启动后打开 [http://127.0.0.1:38080/](http://127.0.0.1:38080/)。在 **API 设置** 或 **工作流设置** 中配置各生成服务。端口冲突时，启动前可设置 `APP_PORT`。 [完整使用教程](./新手运行与使用教程.md) · [macOS 启动说明](./MAC-使用说明.md)

如果 Windows 依赖安装器显示已安装，但启动时仍报缺少模块，请在项目目录的 PowerShell 中重新安装依赖，再运行 `run.bat`。

```powershell
.\python\python.exe -m pip install --force-reinstall -r requirements.txt
```

## 画布助手

从普通画布或智能画布展开 **画布助手**，进入 **连接设置**。选择项目中已配置的平台，或填写 OpenAI 兼容的 API Base URL、模型 ID 和 API Key。模型需要支持工具调用。点输入框底部的模型名称可调思考强度，点旁边的圆环可看最近一次上下文用量。

| 操作 | 用法 |
| --- | --- |
| 对话编辑 | 试试「创建两个提示词节点和一个生成节点，把它们连起来」。一次批量搭建可一次撤销。 |
| 自动排版 | 发送「帮我整理现有节点」或 `/arrange`，按连线整理选区，无选区时整理全图。`/arrange all` 始终整理全图。这两个快捷命令可直接在本地运行。 |
| 会话管理 | 点 **＋** 或输入 `/new` 新建，点会话名称切换。每张画布独立保存多条会话。 |
| 压缩会话 | 点上下文圆环中的 **压缩当前会话**，或输入 `/compact`。助手用摘要续聊，原文可继续翻阅。 |
| 子助手 | 例如说「派子助手检查选中节点的上下游，找出缺少输入的地方」。可展开执行过程查看工具结果。 |
| 超时续办 | 助手会用较短的上下文重试同一步。若再次超时，在当前标签页回到原会话，点 **继续这次任务**。 |

画布和聊天记录保存在项目的 `data/` 目录。模型会收到相关对话和画布数据。自定义模型连接的密钥保存在当前浏览器标签页的会话中。

## 生成与素材

- **工作流与模型**。支持 ComfyUI、RunningHub、ModelScope、火山引擎、即梦 CLI，以及兼容 OpenAI 等协议的 API。可用模型和功能取决于平台配置。 [CLI 接入说明](./CLI/README.md)
- **画布节点**。提供提示词、图片及视频处理、角度控制、循环和 Tripo 3D 等节点。
- **素材库**。可收集网页素材，或在 Photoshop 中取用和存入图片。 [Chrome 商店扩展](https://chromewebstore.google.com/detail/ajfhnbklbmpfaaookhfakohabnpmlcic) · [Chrome 插件源码](./tools/chrome-local-asset-importer/README.md) · [Photoshop 插件](./tools/photoshop-asset-connector/README.md)

<details>
<summary>原作者教程和平台资源</summary>

- [视频教程](https://youtu.be/r_y_9ALr7fg) · [wuli大雄的 B 站主页](https://space.bilibili.com/78652351)
- 原 README 中的平台推广链接。 [apib.ai](https://apib.ai/register?aff=1uyAbb) · [fhl.mom](https://www.fhl.mom/register?aff=86L574B4T2N9)

</details>

## 来源与授权

本仓库基于 wuli大雄（hero8152）的 Infinite Canvas。二次开发须保持开源并注明原作者，商用须取得授权。Commercial use requires authorization. [原项目](https://github.com/hero8152/Infinite-Canvas) · [完整授权条款](./LICENSE)

<details>
<summary>原项目界面截图</summary>

<img width="2079" height="665" alt="image" src="https://github.com/user-attachments/assets/8469923b-f7a2-403c-9c37-e6e789211f28" />

<img width="1865" height="1503" alt="image" src="https://github.com/user-attachments/assets/f4030201-67c6-4845-b08b-b6fdf304afaa" />

<img width="1696" height="1350" alt="b68e144c5b04a322bfd035da4d89aba3" src="https://github.com/user-attachments/assets/0a6090fb-a8dd-4c3d-adee-b1f9233a2d91" />

<img width="1525" height="1473" alt="image" src="https://github.com/user-attachments/assets/6f61fcf9-746c-425b-9e36-cfc8d252da7c" />

<img width="1261" height="864" alt="image" src="https://github.com/user-attachments/assets/57f3e230-3134-488f-8179-d97e7d15383a" />

<img width="1530" height="858" alt="image" src="https://github.com/user-attachments/assets/9990e42d-22d5-4a10-a1e1-ad35a634edd2" />

<img width="1735" height="1400" alt="image" src="https://github.com/user-attachments/assets/d8328ff8-bbe0-4f1c-9ffa-7b56e8a1a51d" />

<img width="2258" height="969" alt="image" src="https://github.com/user-attachments/assets/4a752d99-885d-4ba9-8b86-91b495786b5c" />

<img width="1531" height="1374" alt="image" src="https://github.com/user-attachments/assets/0af79e38-0955-4740-9e65-5c9bb057f58c" />

<img width="2196" height="1040" alt="image" src="https://github.com/user-attachments/assets/6d823668-cde2-4836-8332-1858efe5f520" />

<img width="2214" height="771" alt="image" src="https://github.com/user-attachments/assets/52e10958-753f-45ba-a50e-3bbec27be436" />

</details>
