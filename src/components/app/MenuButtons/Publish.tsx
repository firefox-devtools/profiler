/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import classNames from 'classnames';
import {
  publishPanelOpened,
  updateSharingOption,
  attemptToPublish,
  resetUploadState,
  encodeSanitizedProfile,
  refreshSanitizedProfileEncodings,
  fetchSourceFilesToShare,
} from 'firefox-profiler/actions/publish';
import {
  getProfile,
  getProfileRootRange,
  getHasPreferenceMarkers,
  getContainsPrivateBrowsingInformation,
  getHasJSTracingArgumentValues,
} from 'firefox-profiler/selectors/profile';
import {
  getAbortFunction,
  getCheckedSharingOptions,
  getFilenameStem,
  getUploadPhase,
  getAreSharingOptionsLocked,
  getUploadProgress,
  getUploadProgressString,
  getUploadError,
  getShouldSanitizeByDefault,
  getSanitizedProfileEncodingState,
  getHasSourceCodeToShare,
  getSourceCodeFetchState,
  getSourceFilesToFetch,
} from 'firefox-profiler/selectors/publish';
import { PublishSourceCodeSection } from './PublishSourceCode';
import { BlobUrlLink } from 'firefox-profiler/components/shared/BlobUrlLink';
import { ContextMenu } from 'firefox-profiler/components/shared/ContextMenu';
import { MenuItem, showMenu } from '@firefox-devtools/react-contextmenu';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import prettyBytes from 'firefox-profiler/utils/pretty-bytes';

import explicitConnect, {
  type ConnectedProps,
} from 'firefox-profiler/utils/connect';

import type {
  Profile,
  CheckedSharingOptions,
  SharingMode,
  SourceCodeFetchState,
  StartEndRange,
  UploadPhase,
  SanitizedProfileEncodingState,
  PublishProfileFormat,
} from 'firefox-profiler/types';

import './Publish.css';
import { Localized } from '@fluent/react';

type OwnProps = {
  readonly mode: SharingMode;
  readonly isRepublish?: boolean;
  readonly isProfileOnlyInMemory: boolean;
};

type StateProps = {
  readonly profile: Profile;
  readonly rootRange: StartEndRange;
  readonly shouldShowPreferenceOption: boolean;
  readonly profileContainsPrivateBrowsingInformation: boolean;
  readonly profileHasJSTracingArgumentValues: boolean;
  readonly hasSourceCodeToShare: boolean;
  readonly sourceCodeFetchState: SourceCodeFetchState;
  readonly hasSourceFilesToFetch: boolean;
  readonly checkedSharingOptions: CheckedSharingOptions;
  readonly sanitizedProfileEncodingState: SanitizedProfileEncodingState;
  readonly jsonEncodingState: SanitizedProfileEncodingState;
  readonly downloadFileName: string;
  readonly uploadPhase: UploadPhase;
  readonly areSharingOptionsLocked: boolean;
  readonly uploadProgress: number;
  readonly uploadProgressString: string;
  readonly shouldSanitizeByDefault: boolean;
  readonly uploadError: unknown;
  readonly abortFunction: () => void;
};

type DispatchProps = {
  readonly publishPanelOpened: typeof publishPanelOpened;
  readonly updateSharingOption: typeof updateSharingOption;
  readonly encodeSanitizedProfile: typeof encodeSanitizedProfile;
  readonly refreshSanitizedProfileEncodings: typeof refreshSanitizedProfileEncodings;
  readonly attemptToPublish: typeof attemptToPublish;
  readonly resetUploadState: typeof resetUploadState;
  readonly fetchSourceFilesToShare: typeof fetchSourceFilesToShare;
};

type PublishProps = ConnectedProps<OwnProps, StateProps, DispatchProps>;

function _getFileExtension(format: PublishProfileFormat): string {
  switch (format) {
    case 'jslb-gz':
      return '.jslb.gz';
    case 'json-gz':
      return '.json.gz';
    default:
      throw assertExhaustiveCheck(format);
  }
}

class PublishPanelImpl extends React.PureComponent<PublishProps, {}> {
  _isMounted = false;
  // Revoked once the panel closes rather than right after the click, since
  // the download can still be reading from it.
  _savedProfileBlobUrl: string | null = null;

  override componentDidMount(): void {
    this._isMounted = true;
    this.props.publishPanelOpened(this.props.mode);
    this.props.refreshSanitizedProfileEncodings(this.props.mode);
  }

  override componentDidUpdate(prevProps: PublishProps): void {
    // The last picked files can finish loading outside of this panel, like in
    // the source view. The download button then saves the encoded profile,
    // which has to carry them.
    if (prevProps.hasSourceFilesToFetch && !this.props.hasSourceFilesToFetch) {
      this.props.refreshSanitizedProfileEncodings(this.props.mode);
    }
  }

  override componentWillUnmount(): void {
    this._isMounted = false;
    this._revokeSavedProfileBlobUrl();
  }

  _revokeSavedProfileBlobUrl() {
    if (this._savedProfileBlobUrl !== null) {
      URL.revokeObjectURL(this._savedProfileBlobUrl);
      this._savedProfileBlobUrl = null;
    }
  }

  // Saving only writes out the encoded profile, so when some picked source
  // files aren't loaded yet, load them first, then save what comes out. Like
  // an upload, it leaves out the files that can't be loaded.
  _saveWithSourceFiles = async (format: PublishProfileFormat) => {
    const { mode } = this.props;
    const { wasCancelled } = await this.props.fetchSourceFilesToShare(mode);
    if (!this._isMounted || wasCancelled) {
      return;
    }
    const result = await this.props.encodeSanitizedProfile(mode, format);
    if (!this._isMounted || result.type !== 'SUCCESS') {
      return;
    }
    this._saveProfileBlob(result.profileData, format);
  };

  _onSaveWithSourceFiles = () => {
    this._saveWithSourceFiles('jslb-gz');
  };

  _saveProfileBlob(blob: Blob, format: PublishProfileFormat) {
    this._revokeSavedProfileBlobUrl();
    this._savedProfileBlobUrl = URL.createObjectURL(blob);
    const downloadLink = document.createElement('a');
    downloadLink.href = this._savedProfileBlobUrl;
    downloadLink.download = `${this.props.downloadFileName}${_getFileExtension(format)}`;
    downloadLink.click();
  }

  _onSaveAsJson = () => {
    const { hasSourceFilesToFetch, jsonEncodingState } = this.props;
    if (hasSourceFilesToFetch) {
      this._saveWithSourceFiles('json-gz');
    } else if (jsonEncodingState.phase === 'DONE') {
      this._saveProfileBlob(jsonEncodingState.profileData, 'json-gz');
    }
  };

  _onSaveFormatsMenuShow = () => {
    // With picked files still to load, saving encodes once they're loaded.
    if (!this.props.hasSourceFilesToFetch) {
      this.props.encodeSanitizedProfile(this.props.mode, 'json-gz');
    }
  };

  _onCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const sharingOption = e.target.name as keyof CheckedSharingOptions;
    this.props.updateSharingOption(
      this.props.mode,
      sharingOption,
      e.target.checked
    );

    this.props.refreshSanitizedProfileEncodings(this.props.mode);
  };

  _renderCheckbox(
    slug: keyof CheckedSharingOptions,
    labelL10nId: string,
    additionalContent?: React.ReactNode
  ) {
    const { checkedSharingOptions, areSharingOptionsLocked } = this.props;
    return (
      <label className="photon-label publishPanelDataChoicesLabel">
        <input
          type="checkbox"
          className="photon-checkbox photon-checkbox-default"
          name={slug}
          onChange={this._onCheckboxChange}
          checked={checkedSharingOptions[slug]}
          disabled={areSharingOptionsLocked}
        />
        <span>
          <Localized id={labelL10nId} />
          {additionalContent}
        </span>
      </label>
    );
  }

  _onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    // Otherwise the browser navigates to the form's action, which reloads the
    // app. Unmounting the form during the submit event happens to prevent
    // that today, but shouldn't be relied on.
    event.preventDefault();
    if (this.props.mode === 'download') {
      // The save panel has no submit button and nothing to publish.
      return;
    }
    this.props.attemptToPublish();
  };

  _renderPublishPanel() {
    const {
      shouldShowPreferenceOption,
      profileContainsPrivateBrowsingInformation,
      profileHasJSTracingArgumentValues,
      hasSourceCodeToShare,
      hasSourceFilesToFetch,
      sourceCodeFetchState,
      sanitizedProfileEncodingState,
      jsonEncodingState,
      downloadFileName,
      shouldSanitizeByDefault,
      isRepublish,
      isProfileOnlyInMemory,
      mode,
    } = this.props;

    const isDownload = mode === 'download';

    let title;
    if (isDownload) {
      title = (
        <Localized id="MenuButtons--publish--save-performance-profile">
          Save Performance Profile
        </Localized>
      );
    } else if (isRepublish) {
      title = (
        <Localized id="MenuButtons--publish--reshare-performance-profile">
          Re-share Performance Profile
        </Localized>
      );
    } else {
      title = (
        <Localized id="MenuButtons--publish--share-performance-profile">
          Share Performance Profile
        </Localized>
      );
    }

    return (
      <div data-testid="PublishPanel-container">
        <form
          className="publishPanelContent photon-body-10"
          onSubmit={this._onSubmit}
        >
          <h1 className="publishPanelTitle photon-title-30">{title}</h1>
          {isProfileOnlyInMemory ? (
            <Localized id="MenuButtons--publish--local-profile-description">
              <p className="publishPanelInfoDescription">
                This profile hasn’t been uploaded and will be lost when you
                close this tab. To keep it, either save it to your computer or
                upload it using Share.
              </p>
            </Localized>
          ) : null}
          <p className="publishPanelInfoDescription">
            {isDownload ? (
              <Localized id="MenuButtons--publish--download-info-description">
                Save this profile as a file on your computer.
              </Localized>
            ) : (
              <Localized id="MenuButtons--publish--info-description">
                Upload your profile and make it accessible to anyone with the
                link.
              </Localized>
            )}{' '}
            {shouldSanitizeByDefault ? (
              <Localized id="MenuButtons--publish--info-description-default">
                By default, your personal data is removed.
              </Localized>
            ) : (
              <Localized id="MenuButtons--publish--info-description-firefox-nightly2">
                This profile is from Firefox Nightly, so by default most
                information is included.
              </Localized>
            )}
          </p>
          <h3 className="photon-title-10">
            <Localized id="MenuButtons--publish--include-additional-data">
              Include additional data that may be identifiable
            </Localized>
          </h3>
          <div className="publishPanelDataChoices">
            {this._renderCheckbox(
              'includeHiddenThreads',
              'MenuButtons--publish--renderCheckbox-label-hidden-threads'
            )}
            {this._renderCheckbox(
              'includeFullTimeRange',
              'MenuButtons--publish--renderCheckbox-label-hidden-time'
            )}
            {this._renderCheckbox(
              'includeScreenshots',
              'MenuButtons--publish--renderCheckbox-label-include-screenshots'
            )}
            {this._renderCheckbox(
              'includeUrls',
              'MenuButtons--publish--renderCheckbox-label-resource'
            )}
            {this._renderCheckbox(
              'includeExtension',
              'MenuButtons--publish--renderCheckbox-label-extension'
            )}
            {shouldShowPreferenceOption
              ? this._renderCheckbox(
                  'includePreferenceValues',
                  'MenuButtons--publish--renderCheckbox-label-preference'
                )
              : null}
            {profileContainsPrivateBrowsingInformation
              ? this._renderCheckbox(
                  'includePrivateBrowsingData',
                  'MenuButtons--publish--renderCheckbox-label-private-browsing',
                  <WarningIndicator
                    l10nId="MenuButtons--publish--renderCheckbox-label-private-browsing-warning-image"
                    title="This profile contains private browsing data"
                  />
                )
              : null}
            {profileHasJSTracingArgumentValues
              ? this._renderCheckbox(
                  'includeArgumentValues',
                  'MenuButtons--publish--renderCheckbox-label-argument-values',
                  <WarningIndicator
                    l10nId="MenuButtons--publish--renderCheckbox-label-argument-values-warning-image"
                    title="This profile contains function argument values recorded from the page, which may include personal data"
                  />
                )
              : null}
          </div>
          {hasSourceCodeToShare ? (
            <PublishSourceCodeSection mode={mode} />
          ) : null}
          {sanitizedProfileEncodingState.phase === 'ERROR' ? (
            <div className="photon-message-bar photon-message-bar-error photon-message-bar-inner-content">
              <div className="photon-message-bar-inner-text">
                <Localized id="MenuButtons--publish--error-while-compressing">
                  Error while compressing, try unchecking some checkboxes to
                  reduce the profile size.
                </Localized>
              </div>
            </div>
          ) : null}
          <div className="publishPanelButtons">
            {isDownload ? (
              <div className="publishPanelSplitButton">
                <DownloadButton
                  primary
                  downloadFileName={downloadFileName}
                  sanitizedProfileEncodingState={sanitizedProfileEncodingState}
                  onSaveWithSourceFiles={
                    hasSourceFilesToFetch ? this._onSaveWithSourceFiles : null
                  }
                  isLoadingSourceFiles={sourceCodeFetchState.isFetching}
                />
                <SaveFormatsMenuButton
                  jsonEncodingState={jsonEncodingState}
                  hasSourceFilesToFetch={hasSourceFilesToFetch}
                  isLoadingSourceFiles={sourceCodeFetchState.isFetching}
                  onShow={this._onSaveFormatsMenuShow}
                  onSaveAsJson={this._onSaveAsJson}
                />
              </div>
            ) : (
              <button
                type="submit"
                className="photon-button photon-button-primary publishPanelButton publishPanelButtonsUpload"
                // The upload fetches the picked files itself, so it waits for
                // a "Load now" that is still running.
                disabled={
                  sanitizedProfileEncodingState.phase === 'ERROR' ||
                  sourceCodeFetchState.isFetching
                }
              >
                <span className="publishPanelButtonsSvg publishPanelButtonsSvgUpload" />
                <Localized id="MenuButtons--publish--button-upload">
                  Upload
                </Localized>{' '}
                {sanitizedProfileEncodingState.phase === 'DONE' ? (
                  <span className="menuButtonsDownloadSize">
                    (
                    {prettyBytes(
                      sanitizedProfileEncodingState.profileData.size
                    )}
                    )
                  </span>
                ) : null}
              </button>
            )}
          </div>
        </form>
      </div>
    );
  }

  _renderUploadPanel() {
    const {
      uploadProgress,
      uploadProgressString,
      abortFunction,
      downloadFileName,
      sanitizedProfileEncodingState,
      sourceCodeFetchState,
    } = this.props;

    return (
      <div
        className="publishPanelUpload photon-body-10"
        data-testid="PublishPanel-container"
      >
        <div className="publishPanelUploadTop">
          <div className="publishPanelUploadTitle photon-title-20">
            <Localized id="MenuButtons--publish--upload-title">
              Uploading profile…
            </Localized>
          </div>
          <div className="publishPanelUploadPercentage">
            {sourceCodeFetchState.isFetching ? (
              <Localized
                id="MenuButtons--publish--source-code-loading"
                vars={{
                  completedCount: sourceCodeFetchState.completedCount,
                  totalCount: sourceCodeFetchState.totalCount,
                }}
              >
                <span />
              </Localized>
            ) : (
              uploadProgressString
            )}
          </div>
          <div className="publishPanelUploadBar">
            <div
              className="publishPanelUploadBarInner"
              style={{ width: `${uploadProgress * 100}%` }}
            />
          </div>
        </div>
        <div className="publishPanelButtons">
          <DownloadButton
            downloadFileName={downloadFileName}
            sanitizedProfileEncodingState={sanitizedProfileEncodingState}
          />
          <button
            type="button"
            className="photon-button photon-button-default publishPanelButton publishPanelButtonsCancelUpload"
            onClick={abortFunction}
          >
            <Localized id="MenuButtons--publish--cancel-upload">
              Cancel Upload
            </Localized>
          </button>
        </div>
      </div>
    );
  }

  _renderErrorPanel() {
    const { uploadError: error, resetUploadState } = this.props;
    let message: string =
      'There was an unknown error when trying to upload the profile.';
    if (
      error &&
      typeof error === 'object' &&
      'message' in error &&
      typeof error.message === 'string'
    ) {
      // This is most likely an error, but do a runtime check just in case.
      message = error.message;
    } else if (typeof error === 'string') {
      message = error;
    }

    return (
      <div
        className="publishPanelUpload photon-body-10"
        data-testid="PublishPanel-container"
      >
        <div className="photon-message-bar photon-message-bar-error photon-message-bar-inner-content">
          <div className="photon-message-bar-inner-text">
            <Localized id="MenuButtons--publish--message-something-went-wrong">
              Uh oh, something went wrong when uploading the profile.
            </Localized>
          </div>
          <button
            className="photon-button photon-button-micro photon-message-bar-action-button"
            type="button"
            onClick={resetUploadState}
          >
            <Localized id="MenuButtons--publish--message-try-again">
              Try again
            </Localized>
          </button>
        </div>
        <div className="publishPanelError">{message}</div>
      </div>
    );
  }

  override render() {
    const { uploadPhase, mode } = this.props;
    if (mode === 'download') {
      return this._renderPublishPanel();
    }
    switch (uploadPhase) {
      case 'error':
        return this._renderErrorPanel();
      case 'local':
      case 'uploaded':
        return this._renderPublishPanel();
      case 'uploading':
      case 'compressing':
        return this._renderUploadPanel();
      default:
        throw assertExhaustiveCheck(uploadPhase);
    }
  }
}

export const PublishPanel = explicitConnect<
  OwnProps,
  StateProps,
  DispatchProps
>({
  mapStateToProps: (state, ownProps) => ({
    profile: getProfile(state),
    rootRange: getProfileRootRange(state),
    shouldShowPreferenceOption: getHasPreferenceMarkers(state),
    profileContainsPrivateBrowsingInformation:
      getContainsPrivateBrowsingInformation(state),
    profileHasJSTracingArgumentValues: getHasJSTracingArgumentValues(state),
    hasSourceCodeToShare: getHasSourceCodeToShare(state, ownProps.mode),
    sourceCodeFetchState: getSourceCodeFetchState(state, ownProps.mode),
    hasSourceFilesToFetch: getSourceFilesToFetch(state, ownProps.mode).size > 0,
    checkedSharingOptions: getCheckedSharingOptions(state, ownProps.mode),
    downloadFileName: getFilenameStem(state),
    sanitizedProfileEncodingState: getSanitizedProfileEncodingState(
      state,
      ownProps.mode,
      'jslb-gz'
    ),
    jsonEncodingState: getSanitizedProfileEncodingState(
      state,
      ownProps.mode,
      'json-gz'
    ),
    uploadPhase: getUploadPhase(state),
    areSharingOptionsLocked: getAreSharingOptionsLocked(state, ownProps.mode),
    uploadProgress: getUploadProgress(state),
    uploadProgressString: getUploadProgressString(state),
    uploadError: getUploadError(state),
    shouldSanitizeByDefault: getShouldSanitizeByDefault(state),
    abortFunction: getAbortFunction(state),
  }),
  mapDispatchToProps: {
    publishPanelOpened,
    updateSharingOption,
    encodeSanitizedProfile,
    refreshSanitizedProfileEncodings,
    attemptToPublish,
    resetUploadState,
    fetchSourceFilesToShare,
  },
  component: PublishPanelImpl,
});

type DownloadButtonProps = {
  readonly sanitizedProfileEncodingState: SanitizedProfileEncodingState;
  readonly downloadFileName: string;
  readonly primary?: boolean;
  // Set while some picked source files aren't loaded yet. Save calls it
  // instead of saving the encoded profile, which doesn't have them.
  readonly onSaveWithSourceFiles?: (() => void) | null;
  // While source files are loading, Save waits for them.
  readonly isLoadingSourceFiles?: boolean;
};

type WarningIndicatorProps = {
  readonly l10nId: string;
  readonly title: string;
};

function WarningIndicator({ l10nId, title }: WarningIndicatorProps) {
  return (
    <Localized id={l10nId} attrs={{ title: true }}>
      <span className="publishPanelDataChoicesIndicator" title={title} />
    </Localized>
  );
}

/**
 * The DownloadButton handles unpacking the compressed profile promise.
 */
class DownloadButton extends React.PureComponent<DownloadButtonProps, {}> {
  override render() {
    const {
      sanitizedProfileEncodingState,
      downloadFileName,
      primary,
      onSaveWithSourceFiles,
      isLoadingSourceFiles,
    } = this.props;
    const className = classNames(
      'photon-button publishPanelButton publishPanelButtonsDownload',
      { 'photon-button-primary publishPanelButtonsDownloadPrimary': primary }
    );

    if (isLoadingSourceFiles || onSaveWithSourceFiles) {
      return (
        <button
          type="button"
          className={className}
          disabled={
            isLoadingSourceFiles ||
            sanitizedProfileEncodingState.phase === 'ERROR'
          }
          onClick={onSaveWithSourceFiles ?? undefined}
        >
          <span className="publishPanelButtonsSvg publishPanelButtonsSvgDownload" />
          <Localized id="MenuButtons--publish--save">Save</Localized>
        </button>
      );
    }

    switch (sanitizedProfileEncodingState.phase) {
      case 'DONE': {
        const { profileData } = sanitizedProfileEncodingState;
        return (
          <BlobUrlLink
            blob={profileData}
            download={`${downloadFileName}.jslb.gz`}
            className={className}
          >
            <span className="publishPanelButtonsSvg publishPanelButtonsSvgDownload" />
            <Localized id="MenuButtons--publish--save">Save</Localized>{' '}
            <span className="menuButtonsDownloadSize">
              ({prettyBytes(profileData.size)})
            </span>
          </BlobUrlLink>
        );
      }
      case 'ERROR': {
        return (
          <button type="button" className={className} disabled>
            <Localized id="MenuButtons--publish--save">Save</Localized>
          </button>
        );
      }
      case 'INITIAL':
      case 'ENCODING': {
        return (
          <button
            type="button"
            className={classNames(className, 'publishPanelButtonDisabled')}
          >
            <Localized id="MenuButtons--publish--compressing">
              Compressing…
            </Localized>
          </button>
        );
      }
      default:
        throw assertExhaustiveCheck(sanitizedProfileEncodingState);
    }
  }
}

const SAVE_FORMATS_MENU_ID = 'PublishSaveFormatsContextMenu';

type SaveFormatsMenuButtonProps = {
  readonly jsonEncodingState: SanitizedProfileEncodingState;
  readonly hasSourceFilesToFetch: boolean;
  readonly isLoadingSourceFiles: boolean;
  readonly onShow: () => void;
  readonly onSaveAsJson: () => void;
};

type SaveFormatsMenuButtonState = {
  readonly isMenuVisible: boolean;
  // react-contextmenu hides the menu on mousedown outside of it, so a click on
  // the button while the menu is open has to keep it closed.
  readonly wasMenuVisibleOnMouseDown: boolean;
};

/**
 * The arrow next to the Save button. It opens a menu that saves the profile
 * in other file formats.
 */
class SaveFormatsMenuButton extends React.PureComponent<
  SaveFormatsMenuButtonProps,
  SaveFormatsMenuButtonState
> {
  override state: SaveFormatsMenuButtonState = {
    isMenuVisible: false,
    wasMenuVisibleOnMouseDown: false,
  };

  _onMouseDown = () => {
    this.setState((state) => ({
      wasMenuVisibleOnMouseDown: state.isMenuVisible,
    }));
  };

  override componentDidUpdate(prevProps: SaveFormatsMenuButtonProps) {
    // The menu skips the JSON encoding while picked files are still to load,
    // so start it once they're loaded.
    const hadFilesToLoad =
      prevProps.hasSourceFilesToFetch || prevProps.isLoadingSourceFiles;
    const hasFilesToLoad =
      this.props.hasSourceFilesToFetch || this.props.isLoadingSourceFiles;
    if (this.state.isMenuVisible && hadFilesToLoad && !hasFilesToLoad) {
      this.props.onShow();
    }
  }

  _onClick = (event: React.MouseEvent<HTMLElement>) => {
    // A keyboard activation clicks without a mousedown, so reset the flag.
    const wasMenuVisibleOnMouseDown = this.state.wasMenuVisibleOnMouseDown;
    this.setState({ wasMenuVisibleOnMouseDown: false });
    if (wasMenuVisibleOnMouseDown) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    // The menu has the rtl prop, so it extends to the left of this point.
    showMenu({
      data: null,
      id: SAVE_FORMATS_MENU_ID,
      position: { x: rect.right, y: rect.bottom },
      target: event.target,
    });
  };

  _onShow = () => {
    this.setState({ isMenuVisible: true });
    // Encoding blocks the main thread for a while on large profiles, so let
    // the menu paint first.
    setTimeout(this.props.onShow, 0);
  };

  _onHide = () => {
    this.setState({ isMenuVisible: false });
  };

  _renderSaveAsJsonLabel() {
    const { jsonEncodingState, hasSourceFilesToFetch, isLoadingSourceFiles } =
      this.props;
    const label = (
      <Localized id="MenuButtons--publish--save-as-json">
        Save as JSON
      </Localized>
    );
    if (hasSourceFilesToFetch || isLoadingSourceFiles) {
      return label;
    }
    switch (jsonEncodingState.phase) {
      case 'DONE':
        return (
          <>
            {label}{' '}
            <span className="menuButtonsDownloadSize">
              ({prettyBytes(jsonEncodingState.profileData.size)})
            </span>
          </>
        );
      case 'ERROR':
        return label;
      case 'INITIAL':
      case 'ENCODING':
        return (
          <Localized id="MenuButtons--publish--compressing">
            Compressing…
          </Localized>
        );
      default:
        throw assertExhaustiveCheck(jsonEncodingState);
    }
  }

  override render() {
    const {
      jsonEncodingState,
      hasSourceFilesToFetch,
      isLoadingSourceFiles,
      onSaveAsJson,
    } = this.props;
    const { isMenuVisible } = this.state;
    const canSave =
      !isLoadingSourceFiles &&
      (hasSourceFilesToFetch || jsonEncodingState.phase === 'DONE');
    return (
      <>
        <Localized
          id="MenuButtons--publish--save-formats-button"
          attrs={{ title: true }}
        >
          <button
            type="button"
            className="photon-button photon-button-primary publishPanelSaveFormatsButton"
            title="Save in another format"
            aria-haspopup="menu"
            aria-expanded={isMenuVisible}
            onMouseDown={this._onMouseDown}
            onClick={this._onClick}
          />
        </Localized>
        <ContextMenu
          id={SAVE_FORMATS_MENU_ID}
          rtl
          onShow={this._onShow}
          onHide={this._onHide}
        >
          <MenuItem
            onClick={onSaveAsJson}
            disabled={!canSave}
            preventClose={!canSave}
          >
            {this._renderSaveAsJsonLabel()}
          </MenuItem>
        </ContextMenu>
      </>
    );
  }
}
