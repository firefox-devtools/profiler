/* this source code form is subject to the terms of the mozilla public
 * license, v. 2.0. if a copy of the mpl was not distributed with this
 * file, you can obtain one at http://mozilla.org/mpl/2.0/. */

import { PureComponent, Suspense, lazy } from 'react';
import { Localized } from '@fluent/react';
import explicitConnect from 'firefox-profiler/utils/connect';

import { ResizableWithSplitter } from 'firefox-profiler/components/shared/ResizableWithSplitter';
import { DetailsContainer } from './DetailsContainer';
import { SourceCodeFetcher } from './SourceCodeFetcher';
import { SourceFormatter } from './SourceFormatter';
import { AssemblyCodeFetcher } from './AssemblyCodeFetcher';
import { BottomBox } from './BottomBox';
import { ProfileFilterNavigator } from './ProfileFilterNavigator';
import { MenuButtons } from './MenuButtons';
import { CurrentProfileUploadedInformationLoader } from './CurrentProfileUploadedInformationLoader';
import { SymbolicationStatusOverlay } from './SymbolicationStatusOverlay';
import { ProfileName } from './ProfileName';
import { BeforeUnloadManager } from './BeforeUnloadManager';
import { KeyboardShortcut } from './KeyboardShortcut';
import { LocalizedErrorBoundary } from './ErrorBoundary';

import { returnToZipFileList } from 'firefox-profiler/actions/zipped-profiles';
import { closeChat } from 'firefox-profiler/actions/chat';
import { Timeline } from 'firefox-profiler/components/timeline';
import { getHasZipFile } from 'firefox-profiler/selectors/zipped-profiles';
import { getIsBottomBoxOpen } from 'firefox-profiler/selectors/url-state';
import {
  getIsChatFeatureEnabled,
  getIsChatOpen,
} from 'firefox-profiler/selectors/chat';
import {
  getUploadProgress,
  getUploadPhase,
  getIsHidingStaleProfile,
  getHasSanitizedProfile,
} from 'firefox-profiler/selectors/publish';

import { getIconsWithClassNames } from 'firefox-profiler/selectors/icons';
import { BackgroundImageStyleDef } from 'firefox-profiler/components/shared/StyleDef';
import classNames from 'classnames';
import { DebugWarning } from 'firefox-profiler/components/app/DebugWarning';

import type { IconsWithClassNames } from 'firefox-profiler/types';
import type { ConnectedProps } from 'firefox-profiler/utils/connect';

import './ProfileViewer.css';

// The chat is experimental and brings in a markdown renderer, so it's only
// loaded when opened.
const ChatDrawer = lazy(() =>
  import('firefox-profiler/components/chat/ChatDrawer').then((module) => ({
    default: module.ChatDrawer,
  }))
);

type StateProps = {
  readonly hasZipFile: boolean;
  readonly uploadProgress: number;
  readonly isUploading: boolean;
  readonly isHidingStaleProfile: boolean;
  readonly hasSanitizedProfile: boolean;
  readonly icons: IconsWithClassNames;
  readonly isBottomBoxOpen: boolean;
  readonly isChatFeatureEnabled: boolean;
  readonly isChatOpen: boolean;
};

type DispatchProps = {
  readonly returnToZipFileList: typeof returnToZipFileList;
  readonly closeChat: typeof closeChat;
};

type Props = ConnectedProps<{}, StateProps, DispatchProps>;

class ProfileViewerImpl extends PureComponent<Props> {
  override render() {
    const {
      hasZipFile,
      returnToZipFileList,
      isUploading,
      uploadProgress,
      isHidingStaleProfile,
      hasSanitizedProfile,
      icons,
      isBottomBoxOpen,
      isChatFeatureEnabled,
      isChatOpen,
      closeChat,
    } = this.props;

    return (
      <KeyboardShortcut
        wrapperClassName={classNames({
          profileViewerWrapper: true,
          profileViewerWrapperBackground: hasSanitizedProfile,
        })}
      >
        {[...icons].map(([icon, className]) => (
          <BackgroundImageStyleDef
            className={className}
            url={icon}
            key={className}
          />
        ))}
        <div
          className={classNames({
            profileViewer: true,
            profileViewerFadeInSanitized:
              hasSanitizedProfile && !isHidingStaleProfile,
            profileViewerFadeOut: isHidingStaleProfile,
          })}
        >
          <div className="profileViewerTopBar">
            {hasZipFile ? (
              <button
                type="button"
                className="profileViewerZipButton"
                title="View all files in the archive"
                onClick={returnToZipFileList}
              />
            ) : null}
            <ProfileName />
            <ProfileFilterNavigator />
            {
              // Define a spacer in the middle that will shrink based on the availability
              // of space in the top bar. It will shrink away before any of the items
              // with actual content in them do.
            }
            <div className="profileViewerSpacer" />
            <MenuButtons />
            {isUploading ? (
              <div
                className="publishPanelUploadBarInner"
                style={{ width: `${uploadProgress * 100}%` }}
              />
            ) : null}
          </div>
          <ResizableWithSplitter
            splitterPosition="end"
            controlledProperty="maxHeight"
            percent={false}
            initialSize="270px"
          >
            <Timeline />
          </ResizableWithSplitter>
          <DetailsContainer />
          {isBottomBoxOpen ? (
            <ResizableWithSplitter
              splitterPosition="start"
              controlledProperty="height"
              percent={true}
              initialSize="40%"
            >
              <BottomBox />
            </ResizableWithSplitter>
          ) : null}
          <div id="screenshot-hover"></div>
          <SymbolicationStatusOverlay />
          <BeforeUnloadManager />
          <DebugWarning />
          <CurrentProfileUploadedInformationLoader />
          <SourceCodeFetcher />
          <SourceFormatter />
          <AssemblyCodeFetcher />
        </div>
        {isChatOpen && isChatFeatureEnabled ? (
          <Localized
            id="ChatDrawer--error-boundary-message"
            attrs={{ message: true }}
          >
            <LocalizedErrorBoundary
              message="Uh oh, some unknown error happened in the chat."
              className="profileViewerChatErrorBoundary"
              onClose={closeChat}
            >
              <Suspense fallback={null}>
                <ChatDrawer />
              </Suspense>
            </LocalizedErrorBoundary>
          </Localized>
        ) : null}
      </KeyboardShortcut>
    );
  }
}

export const ProfileViewer = explicitConnect<{}, StateProps, DispatchProps>({
  mapStateToProps: (state) => ({
    hasZipFile: getHasZipFile(state),
    uploadProgress: getUploadProgress(state),
    isUploading: getUploadPhase(state) === 'uploading',
    isHidingStaleProfile: getIsHidingStaleProfile(state),
    hasSanitizedProfile: getHasSanitizedProfile(state),
    icons: getIconsWithClassNames(state),
    isBottomBoxOpen: getIsBottomBoxOpen(state),
    isChatFeatureEnabled: getIsChatFeatureEnabled(state),
    isChatOpen: getIsChatOpen(state),
  }),
  mapDispatchToProps: {
    returnToZipFileList,
    closeChat,
  },
  component: ProfileViewerImpl,
});
