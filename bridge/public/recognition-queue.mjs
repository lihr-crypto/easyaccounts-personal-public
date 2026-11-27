// Files remain in this browser tab only. Successful recognition creates drafts, never ledger entries.
export function createRecognitionQueue({ recognize, onProgress = () => {}, onResult = () => {} }) {
  let entries = [], context = {}, running = false
  function snapshot() {
    return { running, total: entries.length, completed: entries.filter(item => item.state === 'done').length,
      failures: entries.filter(item => item.state === 'failed').map(item => ({ name: item.file.name, error: item.error })) }
  }
  async function process(selected) {
    if (running) throw new Error('识别正在进行，请等待当前任务完成')
    running = true
    try {
      for (let index = 0; index < selected.length; index++) {
        const entry = selected[index]
        onProgress({ name: entry.file.name, current: index + 1, total: selected.length })
        try {
          const result = await recognize(entry.file, { ...context })
          entry.state = 'done'; entry.error = ''
          onResult(result)
        } catch (error) {
          entry.state = 'failed'; entry.error = error.message || '识别失败，请重试'
          if ([401, 403].includes(error.status)) {
            for (const remaining of selected.slice(index + 1)) { remaining.state = 'failed'; remaining.error = '连接已失效，此张尚未识别' }
            break
          }
        }
      }
    } finally { running = false }
    return snapshot()
  }
  async function start(files, hints = {}) {
    if (running) throw new Error('识别正在进行，请等待当前任务完成')
    if (!Array.isArray(files) || files.length === 0 || files.length > 10) throw new Error('一次请选择 1–10 张截图')
    entries = files.map(file => ({ file, state: 'pending', error: '' }))
    context = { ...hints }
    return process(entries)
  }
  const retry = () => process(entries.filter(item => item.state === 'failed'))
  return { start, retry, snapshot }
}
