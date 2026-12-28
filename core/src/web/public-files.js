"use strict";
// rc.108 (2026-12-27): the dashboard's files (public/) are served by express.static, which sat in
// front of every API route, so each API call first looked on disk for a file of that name (public/
// api/...), failed, and went on: 0.5% of TorikBot's busy time in the 12-27 17:47 profile, plus a
// file system call per request. There are no files under public/api, so API calls now skip it.
// Pages, scripts, styles and the plugins' own files are served as before.
function skipApi(files) {
  return function publicFiles(req, res, next) {
    if (typeof req.path === "string" && req.path.startsWith("/api/")) return next();
    return files(req, res, next);
  };
}

module.exports = { skipApi };
