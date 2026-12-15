import { defineComponent } from "vue";

export default defineComponent({
    data() {
        return {
            system: (window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light",
            userTheme: localStorage.theme || "auto",
            fullWidthLog: localStorage.fullWidthLog === "true",
            statusPageTheme: "light",
            forceStatusPageTheme: false,
            path: "",
        };
    },

    computed: {
        theme() {
            if (this.userTheme === "auto") {
                return this.system;
            }
            return this.userTheme;
        },

        isDark() {
            return this.theme === "dark";
        }
    },

    watch: {
        "$route.fullPath"(path) {
            this.path = path;
        },

        userTheme(to) {
            localStorage.theme = to;
            this.applyTheme();
        },

        fullWidthLog(to) {
            localStorage.fullWidthLog = to ? "true" : "false";
        },

        styleElapsedTime(to, from) {
            localStorage.styleElapsedTime = to;
        },

        theme(to, from) {
            document.body.classList.remove(from);
            document.body.classList.add(this.theme);
            this.applyTheme();
        },

        userHeartbeatBar(to, from) {
            localStorage.heartbeatBarTheme = to;
        },

        heartbeatBarTheme(to, from) {
            document.body.classList.remove(from);
            document.body.classList.add(this.heartbeatBarTheme);
        }
    },

    mounted() {
        // Auto follows the device until a fixed choice is made in Settings.
        window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
            this.system = e.matches ? "dark" : "light";
        });

        document.body.classList.add(this.theme);
        this.applyTheme();
    },

    methods: {
        /**
         * Put the theme on <html> (data-theme for a fixed choice, data-bs-theme
         * always) and the matching browser bar colour, as theme.js does at load
         * @returns {void}
         */
        applyTheme() {
            const root = document.documentElement;
            if (this.userTheme === "light" || this.userTheme === "dark") {
                root.setAttribute("data-theme", this.userTheme);
            } else {
                root.removeAttribute("data-theme");
            }
            root.setAttribute("data-bs-theme", this.theme);
            document.querySelector("#theme-color")?.setAttribute("content", this.theme === "dark" ? "#111214" : "#f3f5f7");
        }
    }
});

