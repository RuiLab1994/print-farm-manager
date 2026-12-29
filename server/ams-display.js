// Fork (docs/ams.md): what the AMS views show for a Bambu printer. A printer set to
// "no AMS" prints from the external spool, so it shows only that spool (with the
// material the printer reports for it), never the AMS trays.
function amsForDisplay(details, hasAms) {
  if (!details) return null;
  if (hasAms === 0) return { units: [], external: details.external };
  return details;
}

module.exports = { amsForDisplay };
