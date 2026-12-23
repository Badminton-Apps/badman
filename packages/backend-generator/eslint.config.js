const baseConfig = require("../../eslint.config.js");

// Command-line tools: they print to the console on purpose.
module.exports = [...baseConfig, { rules: { "no-console": "off" } }];
