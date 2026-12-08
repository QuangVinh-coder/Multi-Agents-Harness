/** Xác minh bản Vite và giữ danh sách chính xác các URL mà HTTP được phép phục vụ. */
import fileSystem from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const applicationRoot = fileURLToPath(new URL('../../', import.meta.url));
const manifestName = '.vite/manifest.json';
const contentTypes = new Map([
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'], ['.png', 'image/png'], ['.avif', 'image/avif'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'],
  ['.ico', 'image/x-icon'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
]);
const htmlContentType = 'text/html; charset=utf-8';
const bundledFavicon = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2024%2024'%3E%3Crect%20width='24'%20height='24'%20rx='5'%20fill='%23203B40'/%3E%3Cpath%20d='m12%204%207%204v8l-7%204-7-4V8zm-7%204%207%204%207-4m-7%204v8'%20fill='none'%20stroke='%2353C7B7'%20stroke-width='1.4'/%3E%3C/svg%3E";

/** Xác định thư mục đầu ra theo vị trí ứng dụng, độc lập với thư mục làm việc. */
export function resolveFrontendDirectory(rootDirectory = applicationRoot) {
  return fileSystem.existsSync(path.join(rootDirectory, '.portable'))
    ? path.join(rootDirectory, 'dist')
    : path.join(rootDirectory, 'frontend', 'dist');
}

/** Buộc từng thành phần là mục thật, kể cả junction trên Windows và thư mục .vite. */
function readVerifiedPath(directory, relativePath) {
  let target = directory;
  const segments = relativePath.split('/');
  // Xác minh từ thư mục ngoài cùng đến tệp trước khi đọc.
  for (const [index, segment] of segments.entries()) {
    target = path.join(target, segment);
    const metadata = fileSystem.lstatSync(target);
    if (metadata.isSymbolicLink() || (index === segments.length - 1 ? !metadata.isFile() : !metadata.isDirectory())) {
      throw new Error(`Đường dẫn bản dựng không an toàn: ${relativePath}`);
    }
  }
  return target;
}

/** Kiểm đường dẫn URL và loại tệp trước khi dùng giá trị từ manifest. */
function validateAssetPath(relativePath) {
  if (typeof relativePath !== 'string' ||
      !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/u.test(relativePath) ||
      /(?:^|\/)[^/]*\.(?:\/|$)/u.test(relativePath) ||
      /(?:^|\/)(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|\/|$)/iu.test(relativePath) ||
      /(?:^|\/)(?:api|node_modules)(?:\/|$)/iu.test(relativePath) ||
      /^(?:views\/|controllers\/|app\.js$|styles\.css$)/iu.test(relativePath) ||
      !contentTypes.has(path.extname(relativePath))) {
    throw new Error(`Tệp không được phép trong bản dựng: ${String(relativePath)}`);
  }
}

/** Kiểm manifest dạng object và các liên kết giữa từng mục trước khi đọc đĩa. */
function readManifestGraph(manifestPath) {
  const manifest = JSON.parse(fileSystem.readFileSync(manifestPath, 'utf8'));
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Manifest Vite phải là một object.');
  }
  const entries = new Map(Object.entries(manifest));
  // Kiểm cả những mục được Vite ghi riêng, bao gồm ảnh và entry tải động.
  for (const [entryName, entry] of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Mục manifest không hợp lệ: ${entryName}`);
    }
    validateAssetPath(entry.file);
    // Hai nhóm liên kết đều trỏ tới khóa trong manifest, không trỏ trực tiếp tới đường dẫn đĩa.
    for (const field of ['imports', 'dynamicImports']) {
      if (entry[field] !== undefined &&
          (!Array.isArray(entry[field]) || entry[field].some((key) => typeof key !== 'string' || !entries.has(key)))) {
        throw new Error(`Manifest thiếu liên kết ${field} của ${entryName}`);
      }
    }
    // Hai nhóm tệp phụ đã là đường dẫn tương đối, cần kiểm độc lập với khóa manifest.
    for (const field of ['css', 'assets']) {
      if (entry[field] === undefined) continue;
      if (!Array.isArray(entry[field])) throw new Error(`Danh sách ${field} không hợp lệ: ${entryName}`);
      entry[field].forEach(validateAssetPath);
    }
  }
  const entry = entries.get('index.html');
  if (entry?.isEntry !== true || contentTypes.get(path.extname(entry.file)) !== 'text/javascript; charset=utf-8') {
    throw new Error('Manifest Vite thiếu entry JavaScript của index.html.');
  }
  return { entries, entry };
}

/** Kiểm các script và liên kết tài nguyên của entry HTML khớp danh sách đã xác minh. */
function validateEntryMarkup(markup, entry, assets) {
  const moduleScripts = new Set();
  const stylesheets = new Set();
  // Đọc thẻ nguyên vẹn để href/src và rel/type có thể xuất hiện theo bất kỳ thứ tự nào.
  for (const match of markup.replace(/<!--[\s\S]*?-->/gu, '').matchAll(/<(script|link)\b([^>]*?)>/giu)) {
    const attributes = new Map();
    // Vite dùng thuộc tính có dấu nháy; cờ như crossorigin không chứa giá trị.
    for (const attribute of match[2].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gu)) {
      attributes.set(attribute[1].toLowerCase(), attribute[2] ?? attribute[3] ?? attribute[4]);
    }
    const script = match[1].toLowerCase() === 'script';
    const asset = attributes.get(script ? 'src' : 'href');
    // Chỉ cho phép biểu tượng nhúng cố định; mọi liên kết khác vẫn phải có trong manifest.
    if (!script && attributes.get('rel') === 'icon' && asset === bundledFavicon) continue;
    if (!asset || !assets.has(asset)) throw new Error(`HTML tham chiếu tài nguyên ngoài manifest: ${asset ?? match[1]}`);
    if (script && attributes.get('type') === 'module') moduleScripts.add(asset);
    if (!script && attributes.get('rel') === 'stylesheet') stylesheets.add(asset);
  }
  if (!moduleScripts.has('/' + entry.file) || !entry.css?.length ||
      entry.css.some((stylesheet) => !stylesheets.has('/' + stylesheet))) {
    throw new Error('HTML thiếu entry JavaScript hoặc CSS đã khai báo trong manifest.');
  }
}

/** Tạo bảng URL chỉ đọc từ dist. Bên gọi có thể tra URL và duyệt nhưng không thể thêm đường dẫn. */
export function loadFrontendDistribution(directory = resolveFrontendDirectory(), reservedPaths = []) {
  try {
    const physicalPath = fileSystem.realpathSync(directory);
    // So vị trí tuyệt đối để chặn cả liên kết ở cha của dist, không chỉ ở tệp cuối.
    if (path.relative(physicalPath, path.resolve(directory)) || !fileSystem.statSync(physicalPath).isDirectory()) {
      throw new Error('Thư mục dist đi qua liên kết hoặc không phải thư mục.');
    }
    const indexPath = readVerifiedPath(physicalPath, 'index.html');
    const { entries, entry } = readManifestGraph(readVerifiedPath(physicalPath, manifestName));
    const assets = new Map();
    const claimedPaths = new Map(Array.from(reservedPaths, (urlPath) => [urlPath.toLowerCase(), urlPath]));
    claimedPaths.set('/index.html', '/index.html');
    claimedPaths.set('/viewer', '/viewer');
    const primaryFiles = new Set();

    /** Thêm tệp đã xác minh, cho phép nhiều mục manifest tham chiếu cùng một tệp phụ. */
    function addAsset(relativePath) {
      const urlPath = '/' + relativePath;
      if (assets.has(urlPath)) return;
      const foldedPath = urlPath.toLowerCase();
      if (claimedPaths.has(foldedPath)) throw new Error(`URL bản dựng bị trùng: ${urlPath}`);
      claimedPaths.set(foldedPath, urlPath);
      assets.set(urlPath, Object.freeze({
        filePath: readVerifiedPath(physicalPath, relativePath),
        contentType: contentTypes.get(path.extname(relativePath)),
      }));
    }

    // Các entry chính phải có URL riêng; CSS và asset phụ có thể dùng chung giữa các chunk.
    for (const item of entries.values()) {
      if (primaryFiles.has(item.file)) throw new Error(`Nhiều mục manifest cùng khai báo tệp ${item.file}`);
      primaryFiles.add(item.file);
      addAsset(item.file);
      item.css?.forEach(addAsset);
      item.assets?.forEach(addAsset);
    }
    validateEntryMarkup(fileSystem.readFileSync(indexPath, 'utf8'), entry, assets);
    const index = Object.freeze({ filePath: indexPath, contentType: htmlContentType });
    assets.set('/', index);
    assets.set('/index.html', index);
    assets.set('/viewer', index);
    return Object.freeze({
      directory: physicalPath,
      get: assets.get.bind(assets),
      entries: assets.entries.bind(assets),
    });
  } catch (cause) {
    throw new Error(`ERR_FRONTEND_DISTRIBUTION: ${directory}. ${cause.message} Chạy npm run build:frontend, hoặc đóng gói lại bản Windows Portable.`, { cause });
  }
}

/** Kiểm toàn bộ dist dành cho đóng gói, gồm cả manifest chỉ dùng trên đĩa. */
export function verifyFrontendDistributionTree(distribution) {
  const expectedFiles = new Set([path.join(distribution.directory, manifestName)]);
  // Các URL entry HTML dùng chung một tệp, nên chỉ so tập đường dẫn trên đĩa.
  for (const [, asset] of distribution.entries()) expectedFiles.add(asset.filePath);

  /** Duyệt thư mục đầu ra và loại tệp dư, liên kết hoặc tài nguyên phát triển. */
  function verifyDirectory(directory) {
    for (const entry of fileSystem.readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        verifyDirectory(entryPath);
      } else if (!entry.isFile() || !expectedFiles.delete(entryPath)) {
        throw new Error(`ERR_FRONTEND_DISTRIBUTION: Tệp ngoài manifest trong dist: ${entryPath}`);
      }
    }
  }
  verifyDirectory(distribution.directory);
  if (expectedFiles.size) throw new Error('ERR_FRONTEND_DISTRIBUTION: Thiếu tệp trong dist.');
}
