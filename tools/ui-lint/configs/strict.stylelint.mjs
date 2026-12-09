import plugins from "../node_modules/systomic/lib/stylelint/index.js";

export default {
  plugins,
  rules: {
    "systomic/focus-visible": true,
    "systomic/origin-aware-scale": true,
    "systomic/concentric-radius": true,
    "systomic/hit-slop": true,
    "systomic/input-font-size": true,
    "systomic/animation-duration": true,
    "systomic/dropdown-scroll-padding": true,
    "systomic/letter-spacing": true,
    "systomic/max-blur": [true, { severity: "warning" }],
    "systomic/prefer-dvh": [true, { severity: "warning" }],
    "systomic/prefer-transition": [true, { severity: "warning" }],
  },
};
