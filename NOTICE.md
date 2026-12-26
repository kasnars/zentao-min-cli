# 第三方声明与致谢

本项目自身的许可见 [MIT License](LICENSE)。第三方材料保留其原有版权与许可。

## 参考项目

开发 zentao-min-cli 时参考了 [imyuyu/zentao-cli](https://github.com/imyuyu/zentao-cli) 的禅道接口用法与命令设计，并沿用了本地 Rust 项目中开发和测试工作流的部分说明。为保留来源信息，以下按所参考版本的 LICENSE 文件原样收录 MIT 声明。原文件的版权行仅列出年份。

```text
MIT License

Copyright (c) 2026

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 浏览器登录依赖

本项目通过 [playwright-core](https://github.com/microsoft/playwright) 启动独立浏览器窗口。该依赖采用 [Apache License 2.0](https://github.com/microsoft/playwright/blob/main/LICENSE)，其版权与衍生作品说明见 [Playwright NOTICE](https://github.com/microsoft/playwright/blob/main/NOTICE)。已安装版本的原文位于 `node_modules/playwright-core/LICENSE` 和 `node_modules/playwright-core/NOTICE`。

## HTTP 代理依赖

使用 [Undici](https://github.com/nodejs/undici) 实现网络请求调度和 HTTP/HTTPS 代理连接。以下为该依赖的许可声明。

```text
MIT License

Copyright (c) Matteo Collina and Undici contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 禅道与商标

本仓库不包含禅道服务端发行包。禅道软件及其品牌标识的权利归相应权利人所有。本项目的 MIT 许可不授予第三方商标或服务端软件的使用权。详见[免责声明](DISCLAIMER.md)。
