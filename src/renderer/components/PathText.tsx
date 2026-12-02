import { lastFolder } from '../utils/format';

/** A folder path that shows in full where there is room and only its last folder on a phone. */
export default function PathText({ path, empty }: { path: string; empty?: string }) {
  if (!path) return <span className="path muted">{empty ?? ''}</span>;
  return (
    <span className="path" title={path}>
      <span className="path-full">{path}</span>
      <span className="path-short">{lastFolder(path)}</span>
    </span>
  );
}
