// @flow
import * as React from 'react';
import { Trans } from '@lingui/macro';
import Dialog from '../UI/Dialog';
import FlatButton from '../UI/FlatButton';
import Text from '../UI/Text';
import TextField from '../UI/TextField';
import AlertMessage from '../UI/AlertMessage';
import { ColumnStackLayout } from '../UI/Layout';

export const remoteMcpEnabled = process.env.REACT_APP_REMOTE_MCP_ENABLED === 'true';

type Credential = {| token: string, projectId: string |};
type Control = {|
  credential: ?Credential,
  setCredential: (?Credential) => void,
  setProjectId: (?string) => void,
  setStatus: (string) => void,
  setBusy: (boolean) => void,
|};

export const RemoteMcpContext: React.Context<Control> = React.createContext<Control>({
  credential: null,
  setCredential: () => {},
  setProjectId: () => {},
  setStatus: () => {},
  setBusy: () => {},
});

const styles = {
  trigger: { position: 'fixed', bottom: 12, right: 12, zIndex: 1200 },
};

export const RemoteMcpProvider = ({ children }: {| children: React.Node |}): React.Node => {
  const [credential, setCredential] = React.useState<?Credential>(null);
  const [projectId, setProjectId] = React.useState<?string>(null);
  const [status, setStatus] = React.useState('Disconnected');
  const [busy, setBusy] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const value = React.useMemo(() => ({
    credential, setCredential, setProjectId, setStatus, setBusy,
  }), [credential]);

  if (!remoteMcpEnabled) return children;
  const close = () => {
    setDraft('');
    setOpen(false);
  };
  const connect = () => {
    if (!projectId || busy || credential || draft.trim().length < 32) return;
    setCredential({ token: draft.trim(), projectId });
    setStatus('Connecting');
    close();
  };
  return (
    <RemoteMcpContext.Provider value={value}>
      {children}
      <div style={styles.trigger}>
        <FlatButton
          label={busy ? <Trans>Remote MCP: executing</Trans> : credential ? <Trans>Remote MCP: enabled</Trans> : <Trans>Remote MCP</Trans>}
          disabled={busy}
          onClick={() => setOpen(true)}
        />
      </div>
      {open && (
        <Dialog
          title={<Trans>Remote MCP connection</Trans>}
          open
          maxWidth="sm"
          onRequestClose={close}
          actions={[
            <FlatButton key="close" label={<Trans>Close</Trans>} onClick={close} />,
            credential ? (
              <FlatButton key="disconnect" label={<Trans>Disconnect</Trans>} disabled={busy} onClick={() => {
                setCredential(null);
                setStatus('Disconnected');
                close();
              }} />
            ) : (
              <FlatButton key="connect" primary label={<Trans>Connect</Trans>}
                disabled={busy || !projectId || draft.trim().length < 32} onClick={connect} />
            ),
          ]}
        >
          <ColumnStackLayout noMargin>
            <AlertMessage kind="warning">
              <Trans>Only connect to your trusted, same-origin gateway. Save the project first, close other editors of it, and stop any built-in AI request before connecting. Do not edit the project while a remote tool is executing.</Trans>
            </AlertMessage>
            <Text allowSelection><Trans>Status:</Trans> {status}</Text>
            <Text allowSelection><Trans>Saved cloud project ID:</Trans> {projectId || '—'}</Text>
            {!projectId && <AlertMessage kind="info"><Trans>Open a saved cloud project before connecting.</Trans></AlertMessage>}
            {!credential && (
              <TextField
                type="password"
                value={draft}
                autoComplete="off"
                floatingLabelText={<Trans>Gateway browser access token</Trans>}
                fullWidth
                onChange={(_, value) => setDraft(value)}
              />
            )}
          </ColumnStackLayout>
        </Dialog>
      )}
    </RemoteMcpContext.Provider>
  );
};
