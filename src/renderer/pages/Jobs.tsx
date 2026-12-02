import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { JobRecord, RunAllSummary, WorkerInfo } from '../../shared/types';
import Icon from '../components/Icon';
import JobCard from '../components/JobCard';
import { Snackbar } from '../components/ui';
import { countsSummary, plural } from '../utils/format';

function matches(record: JobRecord, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    record.name.toLowerCase().includes(q) ||
    record.steps.some(
      (step) =>
        step.name.toLowerCase().includes(q) ||
        step.sourcePath.toLowerCase().includes(q) ||
        step.destPath.toLowerCase().includes(q)
    )
  );
}

/** Search only earns its space once there are enough jobs to look through. */
const SEARCH_FROM = 5;

export default function Jobs() {
  const navigate = useNavigate();
  const [jobs, setJobs] = useState<JobRecord[] | null>(null);
  const [machines, setMachines] = useState<WorkerInfo[]>([]);
  const [search, setSearch] = useState('');
  const [summary, setSummary] = useState('');
  const [runningAll, setRunningAll] = useState(false);

  const load = async () => {
    setJobs(await window.fileshuttleAPI.jobs.list());
  };

  useEffect(() => {
    void window.fileshuttleAPI.workers.list().then(setMachines, () => undefined);
    void load();
  }, []);

  const list = jobs ?? [];
  const filtered = list.filter((r) => matches(r, search));
  const enabledCount = list.filter((j) => j.enabled && j.steps.length > 0).length;

  const runAll = async () => {
    setRunningAll(true);
    try {
      const result: RunAllSummary = await window.fileshuttleAPI.jobs.runAll();
      setSummary(`Ran ${plural(result.jobCount, 'job')}: ${countsSummary(result)}.`);
      await load();
    } finally {
      setRunningAll(false);
    }
  };

  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">Jobs</h1>
        {list.length > 0 && (
          <button
            className="outline"
            onClick={() => void runAll()}
            disabled={runningAll || enabledCount === 0}
            title="Run every job that is switched on, one after another"
          >
            <Icon name="play" size={14} />
            {runningAll ? 'Running…' : `Run all on (${enabledCount})`}
          </button>
        )}
        <button className="primary" onClick={() => navigate('/jobs/new')}>
          <Icon name="plus" size={16} />
          New job
        </button>
      </div>

      {list.length >= SEARCH_FROM && (
        <div className="search">
          <Icon name="search" size={16} />
          <input
            type="search"
            aria-label="Search jobs"
            placeholder="Search by job, step or folder"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      )}

      {jobs === null ? null : !list.length ? (
        <div className="empty-state">
          <h2>No jobs yet</h2>
          <p>A job moves, copies, zips or cleans up files — on demand, on a schedule, or when files arrive.</p>
          <button className="primary" onClick={() => navigate('/jobs/new')}>
            <Icon name="plus" size={16} />
            Create your first job
          </button>
        </div>
      ) : !filtered.length ? (
        <div className="empty-state">
          <p>No jobs match &quot;{search}&quot;.</p>
          <button className="outline" onClick={() => setSearch('')}>Clear search</button>
        </div>
      ) : (
        filtered.map((record) => (
          <JobCard
            key={record.id}
            record={record}
            onChanged={load}
            machineName={machines.length > 1 ? machines.find((m) => m.id === record.workerId)?.name : undefined}
          />
        ))
      )}

      <Snackbar message={summary} onDone={() => setSummary('')} />
    </div>
  );
}
