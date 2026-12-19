/* 通用本地执行器：stdin 传入 {"fn":"...","text":"...","opts":{}}，stdout 输出 JSON */
const E = require('./engine.js');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { buf += d; });
process.stdin.on('end', () => {
  try {
    const o = JSON.parse(buf || '{}');
    const fn = o.fn;
    if (!fn || !(fn in E)) {
      throw new Error('未知导出：' + fn + '。可用：' + Object.keys(E).join(', '));
    }
    let out;
    if (typeof E[fn] !== 'function') {
      out = E[fn];
    } else if (fn === 'videoPrescribe') {
      out = E[fn](o.opts || {});
    } else {
      out = E[fn](o.text || '', o.opts || {});
    }
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  } catch (e) {
    process.stderr.write(String(e && e.stack || e) + '\n');
    process.exit(1);
  }
});
