(function () {
  'use strict'
  const state = document.getElementById('state')
  const event = document.getElementById('event')
  const toggle = document.getElementById('switch')
  try {
    const node = window.cep_node ? window.cep_node.require : require
    const path = node('path')
    const folder = decodeURI(window.__adobe_cep__.getSystemPath('extension')).replace(/^file:\/+/, '')
    const bridge = node(path.join(folder, 'bridge.cjs'))
    const host = script => new Promise(resolve => window.__adobe_cep__.evalScript(script, resolve))
    const service = bridge.listen(host, detail => {
      event.textContent = detail
    }, () => {
      state.textContent = '● 已就绪 · 仅本机'
    })
    toggle.onclick = function () {
      const paused = service.toggle()
      state.textContent = paused ? '已暂停接收新请求' : '● 已就绪 · 仅本机'
      toggle.textContent = paused ? '恢复' : '暂停'
    }
    window.addEventListener('beforeunload', service.close)
  } catch (err) {
    state.textContent = '启动失败'
    event.textContent = String(err)
  }
})()
