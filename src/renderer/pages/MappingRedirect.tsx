import { useEffect } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';

/** An old link to a mapping's own page: a mapping is edited in its job now, so this opens that job. */
export default function MappingRedirect() {
  const { id } = useParams();
  const navigate = useNavigate();
  const mappingId = id ? parseInt(id, 10) : NaN;

  useEffect(() => {
    if (!Number.isInteger(mappingId)) return;
    void window.fileshuttleAPI.mappings.get(mappingId).then(
      (record) => navigate(record ? `/jobs/${record.jobId}` : '/', { replace: true }),
      () => navigate('/', { replace: true })
    );
  }, [mappingId]);

  if (!Number.isInteger(mappingId)) return <Navigate to="/" replace />;
  return <p className="muted">Opening the job this mapping belongs to…</p>;
}
