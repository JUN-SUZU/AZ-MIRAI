'use strict';
const assert = require('node:assert/strict');

// Measure rendered foreground/background pairs, including inherited and translucent backgrounds.
async function assertTextContrast(page) {
  const failures = await page.evaluate(() => {
    const rgba = value => {
      const parts = value.match(/[\d.]+/g)?.map(Number) || [0, 0, 0, 0];
      return [parts[0], parts[1], parts[2], parts[3] ?? 1];
    };
    const over = (foreground, background) => foreground.slice(0, 3).map((value, i) => value * foreground[3] + background[i] * (1 - foreground[3]));
    const luminance = rgb => rgb.map(value => {
      const channel = value / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    }).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
    const result = [];
    for (const element of document.querySelectorAll('body *')) {
      if (element.matches('input[type=checkbox],input[type=radio]')) continue;
      if (!element.getClientRects().length || element.closest(':disabled,[aria-disabled="true"]')) continue;
      if (![...element.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim()) && !element.matches('input,select,textarea')) continue;
      const css = getComputedStyle(element);
      if (css.visibility !== 'visible' || Number(css.opacity) === 0) continue;
      const chain = []; for (let current = element; current; current = current.parentElement) chain.unshift(current);
      let background = [255, 255, 255];
      for (const ancestor of chain) background = over(rgba(getComputedStyle(ancestor).backgroundColor), background);
      const foreground = over(rgba(css.color), background), a = luminance(foreground), b = luminance(background);
      const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      if (ratio < 4.5) result.push({ element: element.id || element.tagName, text: element.textContent.trim().slice(0, 40), ratio: Number(ratio.toFixed(2)) });
    }
    return result;
  });
  assert.deepEqual(failures, [], 'Rendered text contrast must be at least 4.5:1');
}
module.exports = { assertTextContrast };
