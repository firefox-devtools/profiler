/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import { Localized } from '@fluent/react';

import { ButtonWithPanel } from 'firefox-profiler/components/shared/ButtonWithPanel';
import { AppUpdateContext } from 'firefox-profiler/contexts/AppUpdateContext';
import { ThemeToggle } from './ThemeToggle';
import { LanguageSwitcher } from './LanguageSwitcher';
import { ServiceWorkerUpdateNotice } from './ServiceWorkerManager';

import './SettingsMenu.css';

type Props = {
  readonly buttonClassName?: string;
  // When true, the panel is positioned tight against the viewport's right edge.
  // Used in the profile-viewer top bar where the cog sits at the screen edge
  // and the default centered placement would overflow.
  readonly rightAligned?: boolean;
};

function SettingsMenuPanel() {
  return (
    <div className="settingsMenuPanel">
      <ServiceWorkerUpdateNotice />
      <div className="settingsMenuRow settingsMenuRow--theme">
        <ThemeToggle />
      </div>
      <div className="settingsMenuLinks">
        <a
          className="settingsMenuLink"
          href="/docs/"
          target="_blank"
          rel="noopener noreferrer"
        >
          <Localized id="SettingsMenu--docs">Documentation</Localized>
          <i className="open-in-new" />
        </a>
        <a
          className="settingsMenuLink"
          href="https://www.mozilla.org/about/legal/terms/mozilla"
          target="_blank"
          rel="noopener noreferrer"
        >
          <Localized id="SettingsMenu--legal">Legal</Localized>
          <i className="open-in-new" />
        </a>
        <a
          className="settingsMenuLink"
          href="https://www.mozilla.org/privacy/websites"
          target="_blank"
          rel="noopener noreferrer"
        >
          <Localized id="SettingsMenu--privacy">Privacy</Localized>
          <i className="open-in-new" />
        </a>
        <a
          className="settingsMenuLink"
          href="https://www.mozilla.org/privacy/websites/#cookies"
          target="_blank"
          rel="noopener noreferrer"
        >
          <Localized id="SettingsMenu--cookies">Cookies</Localized>
          <i className="open-in-new" />
        </a>
      </div>
      <div className="settingsMenuRow settingsMenuRow--language">
        <LanguageSwitcher />
      </div>
    </div>
  );
}

export function SettingsMenu({ buttonClassName, rightAligned }: Props) {
  const panelClassName = rightAligned
    ? 'settingsMenuArrowPanel settingsMenuArrowPanel--rightAligned'
    : 'settingsMenuArrowPanel';
  // The badge tells the user that the panel contains an update notice.
  const hasUpdateNotice = React.useContext(AppUpdateContext).notice !== null;
  return (
    <Localized
      id={
        hasUpdateNotice
          ? 'SettingsMenu--button-with-update-notice'
          : 'SettingsMenu--button'
      }
      attrs={{ title: true }}
    >
      <ButtonWithPanel
        className="settingsMenu"
        buttonClassName={buttonClassName}
        panelClassName={panelClassName}
        title={
          hasUpdateNotice
            ? 'Settings (a new version of the application is available)'
            : 'Settings'
        }
        label={
          hasUpdateNotice ? <span className="settingsMenuUpdateBadge" /> : ''
        }
        panelContent={<SettingsMenuPanel />}
      />
    </Localized>
  );
}
