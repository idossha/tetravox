import DefaultTheme from 'vitepress/theme-without-fonts';
import type { Theme } from 'vitepress';
import DevHub from './dev/DevHub.vue';
import GalleryViewer from './gallery/GalleryViewer.vue';
import Home from './home/Home.vue';
import LiveScene from './live/LiveScene.vue';
import Moved from './Moved.vue';
import './tetravox.css';

/**
 * The default theme, without the Inter files it would load on every page and this site never shows,
 * plus four pieces in their own directories: `home/` is the landing page, `live/` runs the app's own
 * engine in the page, `gallery/` opens a picture large, `dev/` is the developer landing page.
 */
export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('DevHub', DevHub);
    app.component('GalleryViewer', GalleryViewer);
    app.component('Home', Home);
    app.component('LiveScene', LiveScene);
    app.component('Moved', Moved);
  },
} satisfies Theme;
