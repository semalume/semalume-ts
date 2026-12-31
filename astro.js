'use strict';

// Astro integration entry point:
//   import astroSemalume from 'semalume/astro.js';
//   export default defineConfig({ integrations: [astroSemalume({ ... })] });

const { astroSemalume, remarkSemalume, rehypeSemalume } = require('./markdown.js');

module.exports = astroSemalume;
module.exports.astroSemalume = astroSemalume;
module.exports.remarkSemalume = remarkSemalume;
module.exports.rehypeSemalume = rehypeSemalume;
module.exports.default = astroSemalume;
