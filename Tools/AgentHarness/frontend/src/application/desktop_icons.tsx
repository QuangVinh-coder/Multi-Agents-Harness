/** Các biểu tượng nét mảnh dùng chung trên Desktop và trang đăng nhập. */
const iconPaths = {
  chat: 'M4 5h16v12H9l-5 4zM8 9h8m-8 4h5',
  accounts: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM3 10h18m-13 5h4',
  routing: 'M12 8v5m-7 2v-2h14v2M14.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0zM7.5 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0zm14 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z',
  remote: 'M8 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm3 14h2',
  tools: 'M4 5h6l2 2 2-2h6v14h-6l-2 2-2-2H4zm8 2v14',
  sidebar: 'M3 5h18v14H3zM8 5v14',
  control: 'M3 5h18v14H3zM16 5v14',
  expand: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  shrink: 'M9 3v6H3m12-6v6h6m-6 12v-6h6M9 21v-6H3',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19m11-7a4 4 0 1 1-8 0 4 4 0 1 1 8 0z',
  moon: 'M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14z',
  doctor: 'M5 4h14v16H5zM8 9l2 3-2 3m5 0h3',
  logout: 'M10 4H4v16h6m4-12 4 4-4 4m-6-4h10',
  plus: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M6 18 18 6',
  folder: 'M3 7h6l2 2h10v10H3z',
  attach: 'm8 13 6-6a3 3 0 0 1 4 4l-8 8a4 4 0 0 1-6-6l8-8m-2 10 5-5',
  microphone: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zm-3 5v1a6 6 0 0 0 12 0v-1m-6 7v3m-3 0h6',
  refresh: 'M20 11a8 8 0 0 0-14.5-4.5M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5M20 20v-4h-4',
  search: 'M11 4a7 7 0 1 0 4.9 12l4.1 4.1',
  minimize: 'M6 12h12',
  maximize: 'M6 6h12v12H6z',
  board: 'M4 5h16v14H4zM9 5v14M15 5v14',
  usage: 'M4 19h16M7 16v-5m5 5V7m5 9v-8',
  settings: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zm7 3.5-.9-.5.2-1-1.2-2.1-1 .3-.7-.7.2-1-2.2-.8-.6.8h-1l-.6-.8-2.2.8.2 1-.7.7-1-.3-1.2 2.1.2 1-.9.5.9.5-.2 1 1.2 2.1 1-.3.7.7-.2 1 2.2.8.6-.8h1l.6.8 2.2-.8-.2-1 .7-.7 1 .3 1.2-2.1-.2-1z',
};

/** Icon đi kèm nhãn nút nên được ẩn khỏi trình đọc màn hình. */
export function DesktopIcon({ name }: { name: keyof typeof iconPaths }) {
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={iconPaths[name]} /></svg>;
}

/** Dùng khối lập phương của prototype làm dấu hiệu nhận diện trên hai màn hình. */
export function BrandMark() {
  return <span className="brand-mark"><svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
    <defs><path id="icon-mark" d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10m-5-4V9l9-5" /></defs>
    <use href="#icon-mark" />
  </svg></span>;
}
