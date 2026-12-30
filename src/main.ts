import { createApp } from "vue";

import App from "./App.vue";
import { lockViewportScroll } from "./app/platform";
import "./style.css";

lockViewportScroll();
createApp(App).mount("#app");
