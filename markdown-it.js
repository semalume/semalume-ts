'use strict';

// Drop-in Markdown-it plugin entry point:
//   const markdownItSemalume = require('semalume/markdown-it');
//   md.use(markdownItSemalume, { runtime, theme, vocabulary });

const { markdownItPlugin } = require('./markdown.js');

module.exports = markdownItPlugin;
module.exports.markdownItPlugin = markdownItPlugin;
module.exports.markdownItSemalume = markdownItPlugin;
module.exports.default = markdownItPlugin;
