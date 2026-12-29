/** WINTOOLS static build: mirrors the runtime tailwind.config used by the CDN build. */
module.exports = {
  darkMode: "class",
  content: ["../../index.html"],
  theme: {
    extend: {
      colors: {
        primary: "#D9480F",
        "background-light": "#f8f6f6",
        "background-dark": "#221510",
        "manual-bg": "#F1EFE9",
        "manual-ink": "#101214",
      },
      fontFamily: {
        display: ["'Archivo Narrow'", "'PingFang SC'", "'Hiragino Sans GB'", "'Microsoft YaHei'", "'Noto Sans CJK SC'", "sans-serif"],
        sans: ["'IBM Plex Sans'", "'PingFang SC'", "'Hiragino Sans GB'", "'Microsoft YaHei'", "'Noto Sans CJK SC'", "sans-serif"],
        mono: ["'IBM Plex Mono'", "monospace"],
      },
      borderRadius: {
        DEFAULT: "0.125rem",
        lg: "0.25rem",
        xl: "0.5rem",
        full: "0.75rem",
      },
    },
  },
  plugins: [],
};
