/**
 * 生成 README 用的界面截图：用 Electron 打开构建产物中的引导页并截图。
 * 用法：npm run build && npm run screenshot
 */

const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const entry = path.join(root, 'dist', 'index.html')
const output = path.join(root, 'docs', 'assets', 'screenshot.png')

if (!fs.existsSync(entry)) {
  console.error('未找到 dist/index.html，请先执行 npm run build。')
  process.exit(1)
}

app.disableHardwareAcceleration()

app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({
      width: 1280,
      height: 880,
      show: false,
      backgroundColor: '#0f1115',
    })
    await window.loadFile(entry, { hash: '/welcome' })
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const image = await window.webContents.capturePage()
    fs.mkdirSync(path.dirname(output), { recursive: true })
    fs.writeFileSync(output, image.toPNG())
    console.log(`SCREENSHOT_OK ${path.relative(root, output)}`)
    app.exit(0)
  })
  .catch((error) => {
    console.error('截图失败：', error)
    app.exit(1)
  })
