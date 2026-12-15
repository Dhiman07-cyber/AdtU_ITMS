/**
 * Driver Tracker Web Worker Ticker
 * Requests a broadcast tick while the browser is running the worker.
 */
let timer = null;

self.onmessage = function (e) {
  const data = e.data;
  const command = typeof data === 'string' ? data : data?.command;

  if (command === 'start' || command === 'START_TICKER') {
    if (timer) clearInterval(timer);
    const intervalMs = (typeof data === 'object' && data.intervalMs) || 3000;
    timer = setInterval(function () {
      self.postMessage('tick');
    }, intervalMs);
  } else if (command === 'stop' || command === 'STOP_TICKER') {
    if (timer) clearInterval(timer);
    timer = null;
  }
};
