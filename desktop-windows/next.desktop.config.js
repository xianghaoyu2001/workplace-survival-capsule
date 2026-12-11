/** The desktop service routes API requests before handing UI requests to Next. */
module.exports = {
  poweredByHeader: false,
  images: { unoptimized: true },
  generateBuildId: async () => "macst-desktop-20261202",
};
