// @flow
import * as React from 'react';
import { getIDEVersion } from '../Version';
import { handleMcpMessage, makeMcpSession, type CliMcpServerHandlers } from '../MainFrame/CliMcpServer';
import { useMcpServerTools } from '../MainFrame/McpServerTools/UseMcpServerTools';
import { useEditorExecution } from '../MainFrame/UseEditorExecution';
import { type CliCommandRunnerProps } from '../MainFrame/LocalCliCommandRunner';
import { type AttachmentsForResources } from '../EditorFunctions/AttachmentResources';
import UnsavedChangesContext from '../MainFrame/UnsavedChangesContext';
import { cloudStorageProviderInternalName } from '../ProjectsStorage/CloudStorageProvider/CloudStoageProviderInternalName';
import { RemoteMcpContext } from './RemoteMcpProvider';
import { withRemoteAttachments } from './RemoteAttachments';

/**
 * Transport only: the official MCP handler and editor execution context perform
 * all actual project operations. A connection is never silently reattached to a
 * different project or replayed after a lost response.
 */
export const useBrowserRemoteMcp = (props: CliCommandRunnerProps): void => {
  const { project, fileIdentifier, storageProviderName, i18n, projectCreationCallbacks,
    openAskAi, ensureProjectSettingsApplied } = props;
  const { credential, setCredential, setProjectId, setStatus, setBusy } =
    React.useContext(RemoteMcpContext);
  const { triggerUnsavedChanges } = React.useContext(UnsavedChangesContext);
  const projectId = project && storageProviderName === cloudStorageProviderInternalName
    ? fileIdentifier || null : null;
  const authRef = React.useRef<?{| token: string, sessionId: string |}>(null);
  const socketRef = React.useRef<?WebSocket>(null);
  const boundProjectRef = React.useRef<?gdProject>(null);
  const busyRef = React.useRef(false);
  const decorateAttachments = React.useCallback(
    (attachments: AttachmentsForResources) =>
      withRemoteAttachments(attachments, () => authRef.current),
    []
  );
  const { latestRunEditorFunctionCalls, latestSaveProject } = useEditorExecution({
    project,
    i18n,
    fileMetadata: props.fileMetadata,
    resourceManagementProps: props.resourceManagementProps,
    editorFunctionsEditorCallbacks: props.editorFunctionsEditorCallbacks,
    onWillInstallExtension: props.onWillInstallExtension,
    onExtensionInstalled: props.onExtensionInstalled,
    saveProject: props.saveProject,
    decorateAttachments,
  });
  // Lookup tools remain available; tools that create/switch projects or launch
  // a second autonomous writer are deliberately excluded from a remote lease.
  const { lookupTools } = useMcpServerTools({
    i18n, project, projectCreationCallbacks, openAskAi,
  });
  const latestRef = React.useRef({
    project, projectId, lookupTools, ensureProjectSettingsApplied,
    latestRunEditorFunctionCalls, latestSaveProject, triggerUnsavedChanges,
  });
  latestRef.current = {
    project, projectId, lookupTools, ensureProjectSettingsApplied,
    latestRunEditorFunctionCalls, latestSaveProject, triggerUnsavedChanges,
  };

  React.useEffect(() => {
    setProjectId(projectId);
    if (socketRef.current && boundProjectRef.current !== project) {
      socketRef.current.close(1000, 'Project changed');
      setCredential(null);
      setStatus('Project changed; reconnect explicitly');
    } else if (credential && credential.projectId !== projectId) {
      if (socketRef.current) socketRef.current.close(1000, 'Project changed');
      setCredential(null);
      setStatus('Project changed; reconnect explicitly');
    }
  }, [project, projectId, credential, setCredential, setProjectId, setStatus]);

  React.useEffect(() => {
    if (!credential) return;
    const bound = latestRef.current.project;
    if (!bound || latestRef.current.projectId !== credential.projectId || busyRef.current) {
      setCredential(null);
      setStatus('Project is not ready; reconnect explicitly');
      return;
    }
    const url = new URL('/mcp/bridge', window.location.href);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
      setCredential(null);
      setStatus('HTTPS is required');
      return;
    }
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url.toString());
    socketRef.current = socket;
    boundProjectRef.current = bound;
    const session = makeMcpSession();
    let closed = false;
    let ready = false;
    let sessionId = null;
    const assertBound = () => {
      if (closed || latestRef.current.project !== bound ||
          latestRef.current.projectId !== credential.projectId)
        throw new Error('The bound project changed or the connection closed.');
    };
    const handlers: CliMcpServerHandlers = {
      isReadOnly: false,
      usesRemoteAttachments: true,
      getServerVersion: getIDEVersion,
      getOpenedProject: () => {
        assertBound();
        return { name: bound.getName(), location: credential.projectId, isCloudProject: true };
      },
      serverTools: latestRef.current.lookupTools,
      runEditorFunctionCalls: async (calls, options) => {
        assertBound();
        await latestRef.current.ensureProjectSettingsApplied();
        assertBound();
        const report = await latestRef.current.latestRunEditorFunctionCalls(calls, options);
        if (report.didModifyProject) latestRef.current.triggerUnsavedChanges();
        return report;
      },
      saveProject: async () => {
        assertBound();
        return !!(await latestRef.current.latestSaveProject({ skipNewVersionWarning: true }));
      },
    };
    const fail = (message: string) => {
      closed = true;
      socket.close(1000, 'Remote MCP closed');
      if (socketRef.current === socket) {
        authRef.current = null;
        setCredential(null);
        setStatus(message);
      }
    };
    socket.onopen = () => {
      socket.send(JSON.stringify({
        type: 'hello', token: credential.token, projectId: credential.projectId,
      }));
    };
    socket.onmessage = async event => {
      if (closed || socketRef.current !== socket) return;
      try {
        assertBound();
        if (typeof event.data !== 'string') throw new Error('Invalid frame');
        const envelope = JSON.parse(event.data);
        if (!ready && envelope.type === 'ready') {
          ready = true;
          setStatus('Connected; waiting for agent');
          return;
        }
        if (!ready || envelope.type !== 'request' ||
            typeof envelope.sessionId !== 'string' || typeof envelope.nonce !== 'string' ||
            !envelope.message || envelope.message.jsonrpc !== '2.0' ||
            typeof envelope.message.method !== 'string' || busyRef.current)
          throw new Error('Invalid or concurrent request');
        if (sessionId === null) {
          if (envelope.message.method !== 'initialize') throw new Error('Expected initialize');
          sessionId = envelope.sessionId;
        }
        if (sessionId !== envelope.sessionId) throw new Error('Session changed');
        authRef.current = { token: credential.token, sessionId: envelope.sessionId };
        busyRef.current = true;
        setBusy(true);
        setStatus('Executing ' + envelope.message.method);
        try {
          const response = await handleMcpMessage(envelope.message, handlers, session);
          assertBound();
          if (response && socket.readyState === WebSocket.OPEN)
            socket.send(JSON.stringify({ type: 'response', nonce: envelope.nonce, message: response }));
          setStatus('Connected');
        } finally {
          busyRef.current = false;
          setBusy(false);
        }
      } catch (error) {
        fail('Connection stopped; inspect the project before retrying.');
      }
    };
    socket.onerror = () => fail('Gateway connection failed');
    socket.onclose = () => {
      if (socketRef.current !== socket || closed) return;
      fail('Disconnected; reconnect explicitly. Inspect any interrupted changes.');
    };
    return () => {
      closed = true;
      if (socketRef.current === socket) {
        socketRef.current = null;
        boundProjectRef.current = null;
        authRef.current = null;
      }
      socket.close();
    };
  }, [credential, setCredential, setStatus, setBusy]);

  // Prevent ordinary UI input during a remote call. This is not a distributed
  // project lock: other tabs, autosave and previously started AI must not write.
  React.useEffect(() => {
    const block = (event: Event) => {
      if (!busyRef.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const events = ['pointerdown', 'pointerup', 'click', 'keydown', 'beforeinput',
      'contextmenu', 'dragstart', 'drop', 'touchstart'];
    events.forEach(name => window.addEventListener(name, block, { capture: true, passive: false }));
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (busyRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      events.forEach(name => window.removeEventListener(name, block, true));
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, []);
};
