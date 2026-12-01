import { describe, expect, it } from 'vitest';
import { folderProblem, mappingFolderProblem } from './folderPolicy';
import type { FolderRule } from '../../shared/workerSettings';

const rules: FolderRule[] = [
  { path: '/srv/files', mode: 'read-write', deletes: true },
  { path: '/srv/files/keep', mode: 'read-write', deletes: false },
  { path: '/srv/files/keep/ro', mode: 'read', deletes: false },
  { path: 'D:\\Shares\\Media', mode: 'read-write', deletes: true },
];

describe('folderProblem', () => {
  it('allows a folder inside an allowed one, for what that folder allows', () => {
    expect(folderProblem(rules, 'NAS', '/srv/files/in', 'delete')).toBeNull();
    expect(folderProblem(rules, 'NAS', '/srv/files/', 'write')).toBeNull();
    expect(folderProblem(rules, 'NAS', '/srv/files/keep/x', 'write')).toBeNull();
    expect(folderProblem(rules, 'NAS', '/srv/files/keep/ro/x', 'read')).toBeNull();
  });

  it('lets the innermost listed folder decide', () => {
    expect(folderProblem(rules, 'NAS', '/srv/files/keep/x', 'delete')).toMatch(/does not allow deleting/);
    expect(folderProblem(rules, 'NAS', '/srv/files/keep/ro/x', 'write')).toMatch(/reading only/);
  });

  it('refuses a folder outside, a look-alike prefix, a relative path and ".."', () => {
    expect(folderProblem(rules, 'NAS', '/srv/filesystem', 'read')).toMatch(/outside the folders "NAS" allows/);
    expect(folderProblem(rules, 'NAS', 'srv/files', 'read')).toMatch(/not a full path/);
    expect(folderProblem(rules, 'NAS', '/srv/files/../etc', 'read')).toMatch(/“\.\.”/);
    expect(folderProblem([], 'NAS', '/srv/files', 'read')).toMatch(/no allowed folders/);
  });

  it('compares Windows paths ignoring case and slash direction', () => {
    expect(folderProblem(rules, 'PC', 'd:/shares/media/Films', 'delete')).toBeNull();
    expect(folderProblem(rules, 'PC', 'D:\\Shares\\Other', 'read')).toMatch(/outside/);
  });
});

describe('mappingFolderProblem', () => {
  const m = (actionType: 'move' | 'copy' | 'delete', sourcePath: string, destPath = '') => ({ actionType, sourcePath, destPath });
  it('checks the source for what the action does there, and the destination for writing', () => {
    expect(mappingFolderProblem(rules, 'NAS', m('copy', '/srv/files/keep/ro', '/srv/files/out'))).toBeNull();
    expect(mappingFolderProblem(rules, 'NAS', m('move', '/srv/files/keep/ro', '/srv/files/out'))).toMatch(/reading only/);
    expect(mappingFolderProblem(rules, 'NAS', m('copy', '/srv/files/in', '/elsewhere'))).toMatch(/outside/);
    expect(mappingFolderProblem(rules, 'NAS', m('delete', '/srv/files/in'))).toBeNull();
  });
});
