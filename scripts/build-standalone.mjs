/**
 * 打包成「单个 HTML 文件」：双击即玩，不需要服务器，也不需要安装任何东西。
 *
 * 用 rolldown（Rust 原生绑定，不 fork 子进程）而不是 Vite CLI，
 * 这样在没有管道权限的受限环境里也能完成构建。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { rolldown } from 'rolldown';

const OUT_DIR = 'dist';
const TEMPLATE = 'index.html';

const bundle = await rolldown({
  input: 'src/main.ts',
  platform: 'browser',
});

const { output } = await bundle.generate({
  format: 'iife',
  minify: true,
  sourcemap: false,
});

await bundle.close();

const code = output
  .filter((chunk) => chunk.type === 'chunk')
  .map((chunk) => chunk.code)
  .join('\n')
  // 防止包体里出现 </script> 把 HTML 提前截断
  .replace(/<\/script/gi, '<\\/script');

const template = await readFile(TEMPLATE, 'utf8');
const html = template.replace(
  /<script type="module"[^>]*><\/script>/,
  `<script>\n${code}\n</script>`,
);

if (html === template) {
  throw new Error('打包失败：index.html 里没找到入口 script 标签');
}

await mkdir(OUT_DIR, { recursive: true });
await writeFile(`${OUT_DIR}/index.html`, html, 'utf8');
await writeFile(`${OUT_DIR}/扫雷炸弹人.html`, html, 'utf8');

const kb = Math.round(Buffer.byteLength(html) / 1024);
console.log(`✓ 单文件构建完成：dist/index.html（${kb} KB）`);
