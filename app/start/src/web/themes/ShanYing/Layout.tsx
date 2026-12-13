import Header from './Header';
import Footer from './Footer';
import BackToTop from './BackToTop';
import JieqiNotice from './JieqiNotice';

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className="blog-shell sy-theme">
      <main className="blog-main sy-main">
        {/* 页头放滚动容器内（sticky）：百分比宽度与 .sy-frame/.sy-footer-inner
            同源，页头/内容/页脚内容列在所有断点严格同宽对齐。 */}
        <Header />
        {/* 正文容器是 skip-link 的落点：id 用来对锚点，tabIndex=-1 让
            浏览器把焦点挪进来（否则只是滚动过去，焦点还留在链接上）。
            id 与 StartThemeShell 里的 MAIN_CONTENT_ID 保持一致。 */}
        <div className="sy-frame" id="main-content" tabIndex={-1}>{children}</div>
        {/* 页脚放 frame 外：背景通栏（100vw），内容列由 .sy-footer-inner
            收回到与页头/正文同一 frame 宽度。 */}
        <Footer />
      </main>
      <BackToTop />
      <JieqiNotice />
    </div>
  );
}
