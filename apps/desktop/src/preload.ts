import { contextBridge, ipcRenderer } from 'electron';
import type { HostAPI, ProjectSnapshot, LifeView } from '@astrisle/contracts';

const invoke = <T>(method: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(`astrisle:${method}`, ...args);
let generation: string | undefined;
let islandListeners = 0;
const api: HostAPI = {
  getSkillCenter: (...args) => invoke('getSkillCenter', ...args),
  listProjectNotes: (...args) => invoke('listProjectNotes', ...args),
  getProjectNoteSources: (...args) => invoke('getProjectNoteSources', ...args),
  saveProjectNote: (...args) => invoke('saveProjectNote', ...args),
  changeProjectNote: (...args) => invoke('changeProjectNote', ...args),
  draftProjectNote: (...args) => invoke('draftProjectNote', ...args),
  getIslandLife: (workspaceId) => invoke('getIslandLife', workspaceId),
  getLifeSettings: (...args) => invoke('getLifeSettings', ...args),
  updateLifeSettings: (...args) => invoke('updateLifeSettings', ...args),
  forgetLife: (...args) => invoke('forgetLife', ...args),
  setIslandView: async (...args) => {
    if (args.length !== 2) throw new Error('无效的岛屿视图参数');
    const [workspaceId, weatherMode] = args;
    const previous = generation;
    const token = crypto.randomUUID();
    generation = token;
    try {
      return await invoke<LifeView>('setIslandView', {
        workspaceId,
        weatherMode,
        generation: token,
      });
    } catch (error) {
      if (generation === token) generation = previous;
      throw error;
    }
  },
  onIslandLife: (listener) => {
    const callback = (
      _event: Electron.IpcRendererEvent,
      packet: { generation: string; view: LifeView },
    ) => {
      if (packet.generation === generation) listener(packet.view);
    };
    ipcRenderer.on('astrisle:island-life', callback);
    islandListeners++;
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      ipcRenderer.removeListener('astrisle:island-life', callback);
      if (--islandListeners === 0 && generation) {
        void invoke('clearIslandView', generation).catch(() => {});
        generation = undefined;
      }
    };
  },
  bootstrap: () => invoke('bootstrap'),
  getDailyNewsMailbox: (id) => invoke('getDailyNewsMailbox', id),
  getDailyNewsIssue: (id, date) => invoke('getDailyNewsIssue', id, date),
  setDailyNewsSettings: (id, settings) => invoke('setDailyNewsSettings', id, settings),
  retryDailyNews: (id, date) => invoke('retryDailyNews', id, date),
  openDailyNewsSource: (id, date, url) => invoke('openDailyNewsSource', id, date, url),
  getCharacters: () => invoke('getCharacters'),
  createCharacter: (displayName) => invoke('createCharacter', displayName),
  updateCharacter: (id, patch) => invoke('updateCharacter', id, patch),
  importCharacter: (id) => invoke('importCharacter', id),
  prepareCharacterImport: (id) => invoke('prepareCharacterImport', id),
  completeCharacterImport: (id, token, inspection) =>
    invoke('completeCharacterImport', id, token, inspection),
  cancelCharacterImport: (token) => invoke('cancelCharacterImport', token),
  loadCharacterModel: (assetId) => invoke('loadCharacterModel', assetId),
  createWorkspace: (input) => invoke('createWorkspace', input),
  chooseDirectory: () => invoke('chooseDirectory'),
  submit: (input) => invoke('submit', input),
  snapshot: (id) => invoke('snapshot', id),
  askPartner: (input) => invoke('askPartner', input),
  getPartnerDialogue: (commissionId, partnerId) =>
    invoke('getPartnerDialogue', commissionId, partnerId),
  control: (id, action) => invoke('control', id, action),
  updateBudget: (id, budget, revision) => invoke('updateBudget', id, budget, revision),
  answer: (id, answer, approve) => invoke('answer', id, answer, approve),
  revise: (id, instruction, revision) => invoke('revise', id, instruction, revision),
  accept: (id, artifacts) => invoke('accept', id, artifacts),
  artifact: (id) => invoke('artifact', id),
  compareArtifacts: (input) => invoke('compareArtifacts', input),
  requestArtifactRework: (input) => invoke('requestArtifactRework', input),
  exportSourceArtifact: (input) => invoke('exportSourceArtifact', input),
  openArtifact: (id) => invoke('openArtifact', id),
  exportArtifacts: (id) => invoke('exportArtifacts', id),
  prepareApply: (id) => invoke('prepareApply', id),
  prepareGitDelivery: (id) => invoke('prepareGitDelivery', id),
  latestGitDelivery: (id) => invoke('latestGitDelivery', id),
  publishGitDelivery: (id, op) => invoke('publishGitDelivery', id, op),
  inspectGitDelivery: (id, op) => invoke('inspectGitDelivery', id, op),
  getGitPullRequestStatus: (id, op) => invoke('getGitPullRequestStatus', id, op),
  openGitDeliveryOnGitHub: (id, op, target) => invoke('openGitDeliveryOnGitHub', id, op, target),
  apply: (id) => invoke('apply', id),
  inspectApply: (id) => invoke('inspectApply', id),
  prepareRollback: (id) => invoke('prepareRollback', id),
  openApplyBackups: (id) => invoke('openApplyBackups', id),
  saveProvider: (input) => invoke('saveProvider', input),
  testProvider: () => invoke('testProvider'),
  onSnapshot: (listener) => {
    const callback = (_event: Electron.IpcRendererEvent, snapshot: ProjectSnapshot) =>
      listener(snapshot);
    ipcRenderer.on('astrisle:snapshot', callback);
    return () => ipcRenderer.removeListener('astrisle:snapshot', callback);
  },
};
contextBridge.exposeInMainWorld('astrisle', api);
