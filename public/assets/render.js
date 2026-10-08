'use strict';
// Yield until the shell has had a chance to paint, including in background tabs.
function afterPagePaint() {
  return new Promise(resolve => {
    let finished = false;
    const finish = () => { if (!finished) { finished = true; clearTimeout(timeout); resolve(); } };
    const timeout = setTimeout(finish, 100);
    requestAnimationFrame(() => requestAnimationFrame(finish));
  });
}
