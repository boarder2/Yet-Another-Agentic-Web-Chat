// A single rounded pill that can carry up to two counts: an "attention"
// (warning) segment and an "unread" (accent) segment, joined seamlessly so
// they read as one badge instead of two floating circles. Either segment is
// omitted when its count is 0.
const SplitPill = ({
  attention = 0,
  unread,
  size = 18,
}: {
  attention?: number;
  unread: number;
  size?: number;
}) => {
  if (attention <= 0 && unread <= 0) return null;
  const fmt = (n: number) => (n > 99 ? '99+' : n);
  return (
    <span
      className="flex overflow-hidden rounded-pill text-2xs font-bold leading-none"
      style={{ height: size }}
    >
      {attention > 0 && (
        <span
          className="flex items-center justify-center bg-warning text-warning-fg px-1"
          style={{ minWidth: size }}
        >
          {fmt(attention)}
        </span>
      )}
      {unread > 0 && (
        <span
          className="flex items-center justify-center bg-accent text-accent-fg px-1"
          style={{ minWidth: size }}
        >
          {fmt(unread)}
        </span>
      )}
    </span>
  );
};

export default SplitPill;
