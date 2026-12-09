import plugins from "../node_modules/systomic/lib/stylelint/index.js";

export default {
  plugins,
  rules: {
    "systomic/focus-visible": true,
    "systomic/origin-aware-scale": true,
    "systomic/concentric-radius": true,
    "systomic/hit-slop": true,
    "systomic/input-font-size": true,
    "systomic/animation-duration": [true, { severity: "warning" }],
    "systomic/dropdown-scroll-padding": [true, { severity: "warning" }],
    "systomic/letter-spacing": [true, { severity: "warning" }],
    "systomic/max-blur": [true, { severity: "warning" }],
    "systomic/prefer-dvh": [true, { severity: "warning" }],
  },
};
