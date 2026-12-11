// @flow
import * as React from 'react';
import EventsFunctionsExtensionsContext from '../EventsFunctionsExtensionsLoader/EventsFunctionsExtensionsContext';
import UnsavedChangesContext from './UnsavedChangesContext';
import { runCliEditorFunctionCalls, type CliEditorFunctionCall } from './CliEditorFunctions';
import { useEditorFunctionsServices } from '../AiGeneration/UseEditorFunctionsServices';
import { type AttachmentsForResources } from '../EditorFunctions/AttachmentResources';
import { type CliCommandRunnerProps, type RunEditorFunctionCalls, type SaveProject } from './LocalCliCommandRunner';

type Options = {|
  ...Pick<CliCommandRunnerProps,
    'project' | 'i18n' | 'fileMetadata' | 'resourceManagementProps' |
    'editorFunctionsEditorCallbacks' | 'onWillInstallExtension' |
    'onExtensionInstalled' | 'saveProject'>,
  decorateAttachments: AttachmentsForResources => AttachmentsForResources,
|};

/** Shared by Electron CLI/MCP and the opt-in browser MCP transport. */
export const useEditorExecution = ({
  project,
  i18n,
  fileMetadata,
  resourceManagementProps,
  editorFunctionsEditorCallbacks,
  onWillInstallExtension,
  onExtensionInstalled,
  saveProject,
  decorateAttachments,
}: Options): {|
  latestRunEditorFunctionCalls: RunEditorFunctionCalls,
  latestSaveProject: SaveProject,
|} => {
  const eventsFunctionsExtensionsState = React.useContext(EventsFunctionsExtensionsContext);
  const { triggerUnsavedChanges } = React.useContext(UnsavedChangesContext);
  const services = useEditorFunctionsServices({
    project,
    i18n,
    fileMetadata,
    resourceManagementProps,
    onWillInstallExtension,
    onExtensionInstalled,
  });
  const callbacksRef = React.useRef(editorFunctionsEditorCallbacks);
  callbacksRef.current = editorFunctionsEditorCallbacks;
  const runEditorFunctionCalls = React.useCallback(
    (functionCalls: Array<CliEditorFunctionCall>, { runScriptReadOnly }) => {
      if (!project) throw new Error('No project is opened.');
      return runCliEditorFunctionCalls({
        project,
        i18n,
        functionCalls,
        runScriptReadOnly,
        collaborators: {
          ...callbacksRef.current,
          services: {
            ...services,
            attachmentsForResources: decorateAttachments(services.attachmentsForResources),
          },
          eventsFunctionsExtensionsState,
          onWillInstallExtension,
          onExtensionInstalled,
          onExtensionsRegenerated: triggerUnsavedChanges,
        },
      });
    },
    [project, i18n, services, decorateAttachments, eventsFunctionsExtensionsState,
      onWillInstallExtension, onExtensionInstalled, triggerUnsavedChanges]
  );
  const runRef = React.useRef(runEditorFunctionCalls);
  runRef.current = runEditorFunctionCalls;
  const saveRef = React.useRef(saveProject);
  saveRef.current = saveProject;
  const latestRunEditorFunctionCalls: RunEditorFunctionCalls = React.useCallback(
    (calls, options) => runRef.current(calls, options), []
  );
  const latestSaveProject: SaveProject = React.useCallback(
    options => saveRef.current(options), []
  );
  return { latestRunEditorFunctionCalls, latestSaveProject };
};
