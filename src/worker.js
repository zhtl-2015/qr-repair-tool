'use strict';

// This file is prepended with the QRCore bundle by build.py.
self.onmessage = function (event) {
  const msg = event.data || {};
  if (msg.type !== 'decode') return;
  const id = msg.id;
  const started = Date.now();

  function postProgress(p) {
    self.postMessage({ type: 'progress', id: id, progress: p });
  }

  function postCandidate(solution, meta) {
    self.postMessage({ type: 'candidate', id: id, solution: solution, meta: meta });
  }

  try {
    let estimate = null;
    try {
      estimate = self.QRCore.estimateQR(msg.grid, msg.damage, msg.N, msg.opts || {});
    } catch (estimateError) {
      estimate = null;
    }
    self.postMessage({ type: 'estimate', id: id, estimate: estimate });

    const opts = Object.assign({}, msg.opts || {}, {
      onProgress: postProgress,
      onCandidate: postCandidate
    });
    const result = self.QRCore.decodeQR(msg.grid, msg.damage, msg.N, opts);
    result._ms = Math.round(Date.now() - started);
    self.postMessage({ type: 'result', id: id, result: result });
  } catch (err) {
    self.postMessage({
      type: 'error',
      id: id,
      message: err && err.message ? err.message : String(err)
    });
  }
};
