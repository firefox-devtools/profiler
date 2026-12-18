# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

### Localization for the App UI of Profiler

# Naming convention for l10n IDs: "ComponentName--string-summary".
# This allows us to minimize the risk of conflicting IDs throughout the app.
# Please sort alphabetically by (component name), and
# keep strings in order of appearance.

## The following feature names must be treated as a brand. They cannot be translated.

-firefox-brand-name = Firefox
-firefox-android-brand-name = Firefox for Android
-profiler-brand-name = Firefox Profiler
-profiler-brand-short-name = Profiler
-firefox-nightly-brand-name = Firefox Nightly

## AppHeader
## This is used at the top of the homepage and other content pages.

AppHeader--app-header = <header>{ -profiler-brand-name }</header> — <subheader>Web app for { -firefox-brand-name } performance analysis</subheader>
AppHeader--github-icon =
    .title = Go to our Git repository (this opens in a new window)

## ThemeToggle
## They are used at the top right side of the home page to switch between themes.

ThemeToggle--system =
    .title = Follow system theme preference
ThemeToggle--light =
    .title = Use light theme
ThemeToggle--dark =
    .title = Use dark theme

## AppViewRouter
## This is used for displaying errors when loading the application.

AppViewRouter--error-from-post-message = Could not import the profile.
AppViewRouter--error-unpublished = Couldn’t retrieve the profile from { -firefox-brand-name }.
AppViewRouter--error-from-file = Couldn’t read the file or parse the profile in it.
AppViewRouter--error-local = Not implemented yet.
AppViewRouter--error-public = Could not download the profile.
AppViewRouter--error-from-url = Could not download the profile.
AppViewRouter--error-compare = Could not retrieve the profiles.

# This error message is displayed when a Safari-specific error state is encountered.
# Importing profiles from URLs such as http://127.0.0.1:someport/ is not possible in Safari.
# https://profiler.firefox.com/from-url/http%3A%2F%2F127.0.0.1%3A3000%2Fprofile.json/
AppViewRouter--error-from-localhost-url-safari =
    Due to a <a>specific limitation in Safari</a>, { -profiler-brand-name } is unable
    to import profiles from the local machine in this browser. Please open
    this page in { -firefox-brand-name } or Chrome instead.
    .title = Safari cannot import local profiles

# This error message is displayed when the profile is in a newer format version
# than this build of the Profiler is able to read.
AppViewRouter--error-profile-version =
    This profile uses a format that is not supported by this version of { -profiler-brand-name }.
    Try refreshing the page to check if there is an update available for { -profiler-brand-name }.

AppViewRouter--route-not-found--home =
    .specialMessage = The URL you tried to reach was not recognized.

## Backtrace
## This is used to display a backtrace (call stack) for a marker or sample.

# Variables:
#   $function (String) - Name of the function that was inlined.
Backtrace--inlining-badge = (inlined)
    .title = { $function } was inlined into its caller by the compiler.

## CallNodeContextMenu
## This is used as a context menu for the Call Tree, Flame Graph and Stack Chart
## panels.

# Variables:
#   $fileName (String) - Name of the file to open.
CallNodeContextMenu--show-file = Show <strong>{ $fileName }</strong>

CallNodeContextMenu--transform-merge-function = Merge function
    .title =
        Merging a function removes it from the profile, and assigns its time to the
        function that called it. This happens anywhere the function was called in
        the tree.
CallNodeContextMenu--transform-merge-call-node = Merge node only
    .title =
        Merging a node removes it from the profile, and assigns its time to the
        function’s node that called it. It only removes the function from that
        specific part of the tree. Any other places the function was called from
        will remain in the profile.

# This is used as the context menu item title for "Focus on function" and "Focus
# on function (inverted)" transforms.
CallNodeContextMenu--transform-focus-function-title =
    Focusing on a function will remove any sample that does not include that
    function. In addition, it re-roots the call tree so that the function
    is the only root of the tree. This can combine multiple function call sites
    across a profile into one call node.
CallNodeContextMenu--transform-focus-function = Focus on function
    .title = { CallNodeContextMenu--transform-focus-function-title }
CallNodeContextMenu--transform-focus-function-inverted = Focus on function (inverted)
    .title = { CallNodeContextMenu--transform-focus-function-title }

## The translation for "self" in these strings should match the translation used
## in CallTree--samples-self and CallTree--bytes-self. Alternatively it can be
## translated as "self values" or "self time" (though "self time" is less desirable
## because this menu item is also shown in "bytes" mode).

CallNodeContextMenu--transform-focus-self-title =
    Focusing on self is similar to focusing on a function, but only keeps samples
    that contribute to the function’s self time. Samples in callees
    are dropped, and the call tree is re-rooted to the focused function.
CallNodeContextMenu--transform-focus-self = Focus on self only
    .title = { CallNodeContextMenu--transform-focus-self-title }

##

CallNodeContextMenu--transform-focus-subtree = Focus on subtree only
    .title =
        Focusing on a subtree will remove any sample that does not include that
        specific part of the call tree. It pulls out a branch of the call tree,
        however it only does it for that single call node. All other calls
        of the function are ignored.

# This is used as the context menu item to apply the "Focus on category" transform.
# Variables:
#   $categoryName (String) - Name of the category to focus on.
CallNodeContextMenu--transform-focus-category = Focus on category <strong>{ $categoryName }</strong>
    .title =
        Focusing on the nodes that belong to the same category as the selected node,
        thereby merging all nodes that belong to another category.
CallNodeContextMenu--transform-collapse-function-subtree = Collapse function
    .title =
        Collapsing a function will remove everything it called, and assign
        all of the time to the function. This can help simplify a profile that
        calls into code that does not need to be analyzed.

# This is used as the context menu item to apply the "Collapse resource" transform.
# Variables:
#   $nameForResource (String) - Name of the resource to collapse.
CallNodeContextMenu--transform-collapse-resource =
    Collapse <strong>{ $nameForResource }</strong>
    .title =
        Collapsing a resource will flatten out all the calls to that
        resource into a single collapsed call node.
CallNodeContextMenu--transform-collapse-recursion = Collapse recursion
    .title =
        Collapsing recursion removes calls that repeatedly recurse into
        the same function, even with intermediate functions on the stack.
CallNodeContextMenu--transform-collapse-direct-recursion-only = Collapse direct recursion only
    .title =
        Collapsing direct recursion removes calls that repeatedly recurse into
        the same function with no intermediate functions on the stack.
CallNodeContextMenu--transform-drop-function = Drop samples with this function
    .title =
        Dropping samples removes their time from the profile. This is useful to
        eliminate timing information that is not relevant for the analysis.

CallNodeContextMenu--expand-all = Expand all

# Searchfox is a source code indexing tool for Mozilla Firefox.
# See: https://searchfox.org/
CallNodeContextMenu--searchfox = Look up the function name on Searchfox
CallNodeContextMenu--copy-function-name = Copy function name
CallNodeContextMenu--copy-script-url = Copy script URL
CallNodeContextMenu--copy-stack = Copy stack
CallNodeContextMenu--show-the-function-in-devtools = Show the function in DevTools

## CallTree
## This is the component for Call Tree panel.

CallTree--tracing-ms-total = Running Time (ms)
    .title =
        The “total” running time includes a summary of all the time where this
        function was observed to be on the stack. This includes the time where
        the function was actually running, and the time spent in the callers from
        this function.
CallTree--tracing-ms-self = Self (ms)
    .title =
        The “self” time only includes the time where the function was
        the end of the stack. If this function called into other functions,
        then the “other” functions’ time is not included. The “self” time is useful
        for understanding where time was actually spent in a program.
CallTree--samples-total = Total (samples)
    .title =
        The “total” sample count includes a summary of every sample where this
        function was observed to be on the stack. This includes the time where the
        function was actually running, and the time spent in the callers from this
        function.
CallTree--samples-self = Self
    .title =
        The “self” sample count only includes the samples where the function was
        the end of the stack. If this function called into other functions,
        then the “other” functions’ counts are not included. The “self” count is useful
        for understanding where time was actually spent in a program.
CallTree--bytes-total = Total Size (bytes)
    .title =
        The “total size” includes a summary of all of the bytes allocated or
        deallocated while this function was observed to be on the stack. This
        includes both the bytes where the function was actually running, and the
        bytes of the callers from this function.
CallTree--bytes-self = Self (bytes)
    .title =
        The “self” bytes includes the bytes allocated or deallocated while this
        function was the end of the stack. If this function called into
        other functions, then the “other” functions’ bytes are not included.
        The “self” bytes are useful for understanding where memory was actually
        allocated or deallocated in the program.

## Call tree "badges" (icons) with tooltips
##
## These inlining badges are displayed in the call tree in front of some
## functions for native code (C / C++ / Rust). They're a small "inl" icon with
## a tooltip.

# Variables:
#   $calledFunction (String) - Name of the function whose call was sometimes inlined.
CallTree--divergent-inlining-badge =
    .title = Some calls to { $calledFunction } were inlined by the compiler.

# Variables:
#   $calledFunction (String) - Name of the function whose call was inlined.
#   $outerFunction (String) - Name of the outer function into which the called function was inlined.
CallTree--inlining-badge = (inlined)
    .title = Calls to { $calledFunction } were inlined into { $outerFunction } by the compiler.

## CallTreeSidebar
## This is the sidebar component that is used in Call Tree, Function List and
## Flame Graph panels.

CallTreeSidebar--select-a-node = Select a node to display information about it.
CallTreeSidebar--call-node-details = Call node details
CallTreeSidebar--select-a-function = Select a function to display information about it.
CallTreeSidebar--function-details = Function details

## CallTreeSidebar timing information
##
## Firefox Profiler stops the execution of the program every 1ms to record the
## stack. Only thing we know for sure is the stack at that point of time when
## the stack is taken. We try to estimate the time spent in each function and
## translate it to a duration. That's why we use the "traced" word here.
## There is actually no difference between "Traced running time" and "Running
## time" in the context of the profiler. We use "Traced" to emphasize that this
## is an estimation where we have more space in the UI.
##
## "Self time" is the time spent in the function itself, excluding the time spent
## in the functions it called. "Running time" is the time spent in the function
## itself, including the time spent in the functions it called.

CallTreeSidebar--traced-running-time =
    .label = Traced running time
CallTreeSidebar--traced-self-time =
    .label = Traced self time
CallTreeSidebar--running-time =
    .label = Running time
CallTreeSidebar--self-time =
    .label = Self time
CallTreeSidebar--running-samples =
    .label = Running samples
CallTreeSidebar--self-samples =
    .label = Self samples
CallTreeSidebar--running-size =
    .label = Running size
CallTreeSidebar--self-size =
    .label = Self size

CallTreeSidebar--categories = Categories
CallTreeSidebar--implementation = Implementation

CallTreeSidebar--running-milliseconds = Running milliseconds
CallTreeSidebar--running-sample-count = Running sample count
CallTreeSidebar--running-bytes = Running bytes

CallTreeSidebar--self-milliseconds = Self milliseconds
CallTreeSidebar--self-sample-count = Self sample count
CallTreeSidebar--self-bytes = Self bytes

## CompareHome
## This is used in the page to compare two profiles.
## See: https://profiler.firefox.com/compare/

CompareHome--instruction-title = Enter the profile URLs that you’d like to compare
CompareHome--instruction-content =
    The tool will extract the data from the selected track and range for
    each profile, and put them both on the same view to make them easy to
    compare.

CompareHome--form-label-profile1 = Profile 1:
CompareHome--form-label-profile2 = Profile 2:
CompareHome--submit-button =
    .value = Retrieve profiles

## DebugWarning
## This is displayed at the top of the analysis page when the loaded profile is
## a debug build of Firefox.

DebugWarning--warning-message =
    .message =
        This profile was recorded in a build without release optimizations.
        Performance observations might not apply to the release population.

## Details
## This is the bottom panel in the analysis UI. They are generic strings to be
## used at the bottom part of the UI.

Details--open-sidebar-button =
    .title = Open the sidebar
Details--close-sidebar-button =
    .title = Close the sidebar
Details--error-boundary-message =
    .message = Uh oh, some unknown error happened in this panel.

## ErrorBoundary
## This component is shown when an unexpected error is encountered in the application.
## Note that the localization won't be always applied in this component.

# This message will always be displayed after another context-specific message.
ErrorBoundary--report-error-to-developers-description =
    Please report this issue to the developers, including the full
    error as displayed in the Developer Tools’ Web Console.

# This is used in a call to action button, displayed inside the error box.
ErrorBoundary--report-error-on-github = Report the error on GitHub
# A button in the error box that closes the part of the app that failed, for
# example the chat drawer.
ErrorBoundary--close-button = Close

## Settings Menu
## The settings popup opened from the cog icon in the top bar.

SettingsMenu--button =
    .title = Settings
SettingsMenu--docs = Documentation
SettingsMenu--legal = Legal
SettingsMenu--privacy = Privacy
SettingsMenu--cookies = Cookies
SettingsMenu--language-switcher =
    .title = Change language

## FullTimeline
## The timeline component of the full view in the analysis UI at the top of the
## page.

# This string is used as the text of the track selection button.
# Displays the ratio of visible tracks count to total tracks count in the timeline.
# We have spans here to make the numbers bold.
# Variables:
#   $visibleTrackCount (Number) - Visible track count in the timeline
#   $totalTrackCount (Number) - Total track count in the timeline
FullTimeline--tracks-button =
    <span>{ $visibleTrackCount }</span> / <span>{ $totalTrackCount }</span> tracks

## Home page

Home--upload-from-file-input-button = Load a profile from file
Home--upload-from-url-button = Load a profile from a URL
Home--load-from-url-submit-button =
    .value = Load

Home--documentation-button = Documentation
Home--menu-button = Enable { -profiler-brand-name } Menu Button
Home--menu-button-instructions =
    Enable the profiler menu button to start recording a performance
    profile in { -firefox-brand-name }, then analyze it and share it with profiler.firefox.com.

Home--profile-firefox-android-instructions =
    You can also profile { -firefox-android-brand-name }. For more
    information, please consult this documentation:
    <a>Profiling { -firefox-android-brand-name } directly on device</a>.

# The word WebChannel should not be translated.
# This message can be seen on https://main--perf-html.netlify.app/ in the tooltip
# of the "Enable Firefox Profiler menu button" button.
Home--enable-button-unavailable =
    .title = This profiler instance was unable to connect to the WebChannel, so it cannot enable the profiler menu button.

# The word WebChannel, the pref name, and the string "about:config" should not be translated.
# This message can be seen on https://main--perf-html.netlify.app/ .
Home--web-channel-unavailable =
    This profiler instance was unable to connect to the WebChannel. This usually means that it’s
    running on a different host from the one that is specified in the preference
    <code>devtools.performance.recording.ui-base-url</code>. If you would like to capture new
    profiles with this instance, and give it programmatic control of the profiler menu button,
    you can go to <code>about:config</code> and change the preference.

Home--record-instructions =
    To start profiling, click on the profiling button, or use the
    keyboard shortcuts. The icon is blue when a profile is recording.
    Hit <kbd>Capture</kbd> to load the data into profiler.firefox.com.

Home--instructions-content2 =
    Recording performance profiles requires <a>{ -firefox-brand-name } for desktop</a>.
    However, existing profiles can be viewed in any modern browser.

Home--fenix-instructions-directly =
    { -firefox-android-brand-name } can be profiled directly on this device. For
    more information, read <a>Profiling { -firefox-android-brand-name } directly on device</a>.

Home--fenix-instructions-remotely =
    You can also profile { -firefox-android-brand-name } remotely from { -firefox-brand-name }
    for desktop. For more information, please consult this documentation:
    <a>Profiling { -firefox-android-brand-name } remotely</a>.

Home--record-instructions-start-stop = Stop and start profiling
Home--record-instructions-capture-load = Capture and load profile
Home--profiler-motto = Capture a performance profile. Analyze it. Share it. Make the web faster.
Home--additional-content-title = Load existing profiles
Home--additional-content-content = You can <strong>drag and drop</strong> a profile file here to load it, or:
Home--compare-recordings-info = You can also compare recordings. <a>Open the comparing interface.</a>
Home--your-recent-uploaded-recordings-title = Your recent uploaded recordings

Home--dark-mode-title = Dark mode

# We replace the elements such as <perf> and <simpleperf> with links to the
# documentation to use these tools.
Home--load-files-from-other-tools2 =
    The { -profiler-brand-name } can also import profiles from other profilers, such as
    <perf>Linux perf</perf>, <simpleperf>Android SimplePerf</simpleperf>, the
    Chrome performance panel, <androidstudio>Android Studio</androidstudio>, or
    any file using the <dhat>dhat format</dhat> or <traceevent>Google’s Trace Event
    Format</traceevent>. <write>Learn how to write your
    own importer</write>.

Home--install-chrome-extension = Install the Chrome extension
Home--chrome-extension-instructions = Use the <a>{ -profiler-brand-name } extension for Chrome</a>
    to capture performance profiles in Chrome and analyze them in the
    { -profiler-brand-name }. Install the extension from the Chrome Web Store.
Home--chrome-extension-recording-instructions = Once installed, use the extension’s
    toolbar icon or the shortcuts to start and stop profiling. You can also
    export profiles and load them here for detailed analysis.

## IdleSearchField
## The component that is used for all the search inputs in the application.

# `/` here overrides Firefox's Type Ahead Find shortcut, which would
# otherwise trigger an unhelpful find bar on top of the profiler UI.
# The shortcut itself is not localizable.
IdleSearchField--search-input2 =
    .placeholder = Enter filter terms (/)

## JsTracerSettings
## JSTracer is an experimental feature and it's currently disabled. See Bug 1565788.

JsTracerSettings--show-only-self-time = Show only self time
    .title = Show only the time spent in a call node, ignoring its children.

## ListOfPublishedProfiles
## This is the component that displays all the profiles the user has uploaded.
## It's displayed both in the homepage and in the uploaded recordings page.

# This string is used on the tooltip of the published profile links.
# Variables:
#   $smallProfileName (String) - Shortened name for the published Profile.
ListOfPublishedProfiles--published-profiles-link =
    .title = Click here to load profile { $smallProfileName }

ListOfPublishedProfiles--published-profiles-delete-button-disabled = Delete
    .title = This profile cannot be deleted because we lack the authorization information.

ListOfPublishedProfiles--uploaded-profile-information-list-empty = No profile has been uploaded yet!

# This string is used below the 'Your recent uploaded recordings' list section.
# Variables:
#   $profilesRestCount (Number) - Remaining numbers of the uploaded profiles which are not listed under 'Your recent uploaded recordings'.
ListOfPublishedProfiles--uploaded-profile-information-label = See and manage all your recordings ({ $profilesRestCount } more)

# Depending on the number of uploaded profiles, the message is different.
# Variables:
#   $uploadedProfileCount (Number) - Total numbers of the uploaded profiles.
ListOfPublishedProfiles--uploaded-profile-information-list =
    { $uploadedProfileCount ->
        [one] Manage this recording
       *[other] Manage these recordings
    }

## MarkerContextMenu
## This is used as a context menu for the Marker Chart, Marker Table and Network
## panels.

MarkerContextMenu--set-selection-from-duration = Set selection from marker’s duration
MarkerContextMenu--start-selection-here = Start selection here
MarkerContextMenu--end-selection-here = End selection here
MarkerContextMenu--start-selection-at-marker-start =
    Start selection at marker’s <strong>start</strong>
MarkerContextMenu--start-selection-at-marker-end =
    Start selection at marker’s <strong>end</strong>
MarkerContextMenu--end-selection-at-marker-start =
    End selection at marker’s <strong>start</strong>
MarkerContextMenu--end-selection-at-marker-end =
    End selection at marker’s <strong>end</strong>
MarkerContextMenu--copy-description = Copy description
MarkerContextMenu--copy-call-stack = Copy call stack
MarkerContextMenu--copy-url = Copy URL
MarkerContextMenu--copy-page-url = Copy page URL
MarkerContextMenu--copy-as-json = Copy as JSON

# This string is used on the marker context menu item when right clicked on an
# IPC marker.
# Variables:
#   $threadName (String) - Name of the thread that will be selected.
MarkerContextMenu--select-the-receiver-thread =
    Select the receiver thread “<strong>{ $threadName }</strong>”

# This string is used on the marker context menu item when right clicked on an
# IPC marker.
# Variables:
#   $threadName (String) - Name of the thread that will be selected.
MarkerContextMenu--select-the-sender-thread =
    Select the sender thread “<strong>{ $threadName }</strong>”

## MarkerFiltersContextMenu
## This is the menu when filter icon is clicked in Marker Chart and Marker Table
## panels.

# This string is used on the marker filters menu item when clicked on the filter icon.
# Variables:
#   $filter (String) - Search string that will be used to filter the markers.
MarkerFiltersContextMenu--drop-samples-outside-of-markers-matching =
    Drop samples outside of markers matching “<strong>{ $filter }</strong>”

## MarkerCopyTableContextMenu
## This is the menu when the copy icon is clicked in Marker Chart and Marker
## Table panels.

MarkerCopyTableContextMenu--copy-table-as-plain =
    Copy marker table as plain text

MarkerCopyTableContextMenu--copy-table-as-markdown =
    Copy marker table as Markdown

## MarkerSettings
## This is used in all panels related to markers.

MarkerSettings--panel-search =
    .label = Filter Markers:
    .title = Only display markers that match a certain name

MarkerSettings--marker-filters =
    .title = Marker Filters

MarkerSettings--copy-table =
    .title = Copy table as text

# This string is used when the user tries to copy a marker table with
# more than 10000 rows.
# Variable:
#   $rows (Number) - Number of rows the marker table has
#   $maxRows (Number) - Number of maximum rows that can be copied
MarkerSettings--copy-table-exceeed-max-rows =
    The number of rows exceeds the limit: { $rows } > { $maxRows }. Only the first { $maxRows } rows will be copied.

## MarkerSidebar
## This is the sidebar component that is used in Marker Table panel.

MarkerSidebar--select-a-marker = Select a marker to display information about it.

## MarkerTable
## This is the component for Marker Table panel.

MarkerTable--start = Start
MarkerTable--duration = Duration
MarkerTable--name = Name
MarkerTable--details = Details

## MarkerTooltip
## This is the component for Marker Tooltip panel.

# This is used as the tooltip for the filter button in marker tooltips.
# Variables:
#   $filter (String) - Search string that will be used to filter the markers.
MarkerTooltip--filter-button-tooltip =
    .title = Only show markers matching: “{ $filter }”
    .aria-label = Only show markers matching: “{ $filter }”

## MenuButtons
## These strings are used for the buttons at the top of the profile viewer.

MenuButtons--index--metaInfo-button =
    .label = Profile Info

MenuButtons--index--full-view = Full View
MenuButtons--index--cancel-upload = Cancel Upload
MenuButtons--index--save =
    .label = Save…

MenuButtons--index--share =
    .label = Share…

MenuButtons--index--reshare =
    .label = Re-share…

MenuButtons--index--share-error-uploading =
    .label = Error uploading

MenuButtons--index--revert = Revert to Original Profile
MenuButtons--index--ask-about-profile = Ask about this profile
# The tooltip of the button that opens the chat. The button only shows an icon
# when the window is narrow.
MenuButtons--index--ask-about-profile-button =
    .title = Ask about this profile
# The tooltip of the button that opens the chat, when the chat is still
# answering after its drawer was closed.
MenuButtons--index--ask-about-profile-working-button =
    .title = The chat is still working on an answer.

MenuButtons--permalink--button =
    .label = Permalink

## ChatDrawer
## The experimental chat drawer that answers questions about the profile, using
## an AI model that inspects the profile with profiler-cli commands. The model
## comes from a provider the user picks: Anthropic, OpenAI, OpenRouter, a model
## running on the user's computer, or another server compatible with the OpenAI
## API. "Anthropic", "OpenAI", "OpenRouter", "Ollama" and "LM Studio" are
## company or product names
## and "profiler-cli" a program name, they should not be translated.

ChatDrawer--title = Ask about this profile
ChatDrawer--new-chat-button =
    .title = New chat
ChatDrawer--settings-button =
    .title = Settings
ChatDrawer--close-button =
    .title = Close
ChatDrawer--error-boundary-message =
    .message = Uh oh, some unknown error happened in the chat.

# Shown at the top of the chat the first time, before any provider is set up.
ChatProviderSettings--intro = Ask questions about this profile in plain language. An AI model looks through the profile and explains what it finds, using your own account with the provider you choose.
ChatProviderSettings--provider-label = Provider
ChatProviderSettings--provider-anthropic = Anthropic
ChatProviderSettings--provider-openai = OpenAI
ChatProviderSettings--provider-openrouter = OpenRouter
ChatProviderSettings--provider-local = Local model (Ollama, LM Studio)
ChatProviderSettings--provider-custom = Other OpenAI-compatible server
ChatProviderSettings--description-anthropic = Enter an <a>Anthropic API key</a> to ask questions about this profile.
ChatProviderSettings--description-openai = Enter an <a>OpenAI API key</a> and pick a model to ask questions about this profile.
ChatProviderSettings--description-openrouter = Connect your OpenRouter account to create an API key for this site, or paste an existing <a>OpenRouter key</a>. OpenRouter gives access to models from many providers.
ChatProviderSettings--description-local = Use a model running on this computer, through its OpenAI-compatible API. The model needs to support tool calling and a long context. Ollama needs to allow requests from this site, see the <a>documentation</a>.
ChatProviderSettings--description-custom = Use any server that implements the OpenAI Chat Completions API, such as a company gateway. The model needs to support tool calling.
ChatProviderSettings--privacy-anthropic = Settings are stored in this browser only. Your questions and the parts of the profile needed to answer them, such as function names, URLs and marker data, are sent to Anthropic.
ChatProviderSettings--privacy-openai = Settings are stored in this browser only. Your questions and the parts of the profile needed to answer them, such as function names, URLs and marker data, are sent to OpenAI.
ChatProviderSettings--privacy-openrouter = Settings are stored in this browser only. Your questions and the parts of the profile needed to answer them, such as function names, URLs and marker data, are sent to OpenRouter and to the provider of the model you pick. You can revoke the key in your <a>OpenRouter settings</a>.
ChatProviderSettings--privacy-local = Settings are stored in this browser only. Your questions and the parts of the profile needed to answer them stay on this computer, unless the URL points to another machine.
ChatProviderSettings--privacy-custom = Settings are stored in this browser only. Your questions and the parts of the profile needed to answer them, such as function names, URLs and marker data, are sent to the server at this URL.
ChatProviderSettings--connect-openrouter-button = Connect OpenRouter
ChatProviderSettings--connect-waiting = Finish signing in to OpenRouter in the window that opened.
ChatProviderSettings--connect-popup-blocked = The OpenRouter window was blocked. Allow pop-ups for this site, or paste a key instead.
ChatProviderSettings--connect-cancelled = The OpenRouter sign-in was cancelled.
ChatProviderSettings--connect-window-closed = The OpenRouter window was closed before the sign-in finished.
ChatProviderSettings--connect-timed-out = The OpenRouter sign-in took too long. Connect again to retry.
ChatProviderSettings--connect-no-code = OpenRouter didn’t send back a sign-in code. Connect again to retry.
# Variables:
#   $message (String) - The error message, in English.
ChatProviderSettings--connect-error = Could not connect OpenRouter: { $message }
ChatProviderSettings--base-url-label = Server URL
ChatProviderSettings--api-key-label = API key
ChatProviderSettings--api-key-optional-label = API key (optional)
ChatProviderSettings--model-label = Model
ChatProviderSettings--model-input =
    .placeholder = Model name
ChatProviderSettings--model-select-placeholder = Choose a model
# The last option of the model list. It lets the user type a model name that
# isn't in the list.
ChatProviderSettings--model-select-other = Other…
ChatProviderSettings--models-loading = Loading the model list…
# Variables:
#   $message (String) - The error message, in English.
ChatProviderSettings--models-error = Could not load the model list ({ $message }). Type the model name instead.
ChatProviderSettings--save-button = Save
ChatProviderSettings--cancel-button = Cancel
ChatProviderSettings--forget-key-button = Forget key

# The box where the user types a question for the AI model.
ChatComposer--input =
    .placeholder = Ask about this profile
    .aria-label = Your question
# The box where the user types a question for the AI model, once the
# conversation has started.
ChatComposer--follow-up-input =
    .placeholder = Ask a follow-up question
    .aria-label = Your question
# A list above the message box of what the user is looking at, which is sent
# to the AI model with each question.
ChatComposer--context-list =
    .aria-label = Sent with your question
# Shown before the name of the selected thread, in the list of what is sent to
# the AI model with each question.
ChatComposer--context-thread = Thread
# Shown before the range that the timeline is zoomed in to, in the list of what
# is sent to the AI model with each question.
ChatComposer--context-committed-range = Zoomed in
# Shown before the range selected in the timeline, in the list of what is sent
# to the AI model with each question.
ChatComposer--context-preview-selection = Selection
# Shown before the name of the function selected in the call tree, flame graph
# or stack chart, in the list of what is sent to the AI model with each
# question.
ChatComposer--context-function = Function
# Shown before the name of the selected marker, in the list of what is sent to
# the AI model with each question.
ChatComposer--context-marker = Marker
# Shown before the name of the network request selected in the network chart,
# in the list of what is sent to the AI model with each question.
ChatComposer--context-network-request = Request
# A range of time in the profile, for example "2.1s–4.8s".
# Variables:
#   $start (String) - The start of the range, formatted with its unit.
#   $end (String) - The end of the range, formatted with its unit.
ChatComposer--context-range = { $start }–{ $end }
# A button showing the name of the AI model that answers, which opens the chat
# settings.
# Variables:
#   $model (String) - The name of the AI model, such as "claude-opus-5-5".
ChatComposer--model-button =
    .title = Change the provider or the model
    .aria-label = Model: { $model }
ChatComposer--send-button = Send
ChatComposer--stop-button = Stop

ChatTranscript--empty = Ask a question about this profile, or start with one of these.
# A suggested question, shown as a button in the empty chat. Clicking it sends
# this text to the AI model as the question.
ChatTranscript--suggestion-selected-range = Why is the selected range slow?
# A suggested question, shown as a button in the empty chat. Clicking it sends
# this text to the AI model as the question.
# Variables:
#   $functionName (String) - The name of the function selected in the call tree, flame graph or stack chart.
ChatTranscript--suggestion-selected-function = What does { $functionName } do, and what calls it?
# A suggested question, shown as a button in the empty chat. Clicking it sends
# this text to the AI model as the question.
# Variables:
#   $markerName (String) - The name of the marker selected in the marker chart or marker table.
ChatTranscript--suggestion-selected-marker = What does the selected { $markerName } marker show?
# A suggested question, shown as a button in the empty chat. Clicking it sends
# this text to the AI model as the question.
ChatTranscript--suggestion-selected-network-request = Why does the selected network request take this long?
# A suggested question, shown as a button in the empty chat. Clicking it sends
# this text to the AI model as the question.
ChatTranscript--suggestion-longest-markers = Which markers take the longest?
# A suggested question, shown as a button in the empty chat. Clicking it sends
# this text to the AI model as the question.
ChatTranscript--suggestion-main-thread-functions = Which functions take the most time on the main thread?
# A suggested question, shown as a button in the empty chat. Clicking it sends
# this text to the AI model as the question.
ChatTranscript--suggestion-busiest-threads = Which threads are the busiest?
# A suggested question, shown as a button in the empty chat. Clicking it sends
# this text to the AI model as the question.
ChatTranscript--suggestion-main-problems = What are the main performance problems in this profile?
ChatTranscript--thinking = Thinking…
# Shown in place of the profiler commands that the AI model is running. It can
# be expanded to see the commands.
ChatTranscript--tool-group-running = Running profiler commands…
# Shown in place of the profiler commands that the AI model ran. It can be
# expanded to see the commands and their output.
# Variables:
#   $count (Number) - The number of commands, at least 2.
ChatTranscript--tool-group-done =
    { $count ->
        [one] Ran { $count } profiler command
       *[other] Ran { $count } profiler commands
    }
# Shown in place of the profiler commands that the AI model ran, when some of
# them changed the view, for example the selected thread or the zoomed-in
# range. It can be expanded to see the commands and their output.
# Variables:
#   $count (Number) - The number of commands, at least 2.
ChatTranscript--tool-group-done-changed-view =
    { $count ->
        [one] Ran { $count } profiler command and changed the view
       *[other] Ran { $count } profiler commands and changed the view
    }
# Shown before a profiler command that the AI model ran and that changed the
# view, for example the selected thread or the zoomed-in range.
ChatTranscript--tool-call-changed-view = Changed the view:
# Shown before a profiler command that the AI model ran and that failed.
ChatTranscript--tool-call-failed = Failed:
# The tooltip of a thread handle, such as "t-3", in an answer of the AI model.
# Clicking it selects the thread.
ChatTranscript--thread-handle =
    .title = Select this thread
# The tooltip of a function handle, such as "f-120", in an answer of the AI
# model. Clicking it shows the function in the function list.
ChatTranscript--function-handle =
    .title = Show this function in the function list
# The tooltip of a marker handle, such as "m-3-42", in an answer of the AI
# model. Clicking it selects the marker in the marker chart or marker table.
ChatTranscript--marker-handle =
    .title = Select this marker
# A button after an answer of the AI model, which copies the answer as
# markdown.
ChatTranscript--copy-button = Copy
# Shown in place of the label of the copy button for a moment, after the
# answer was copied.
ChatTranscript--copy-button-copied = Copied
# A button after an answer of the AI model, when the profiler commands that
# the model ran changed the view, for example the selected thread or the
# zoomed-in range. Clicking it goes back to the view from before the question.
ChatTranscript--restore-view-button = Restore my view
# A heading before the footnotes of an answer, only read by screen readers.
ChatTranscript--footnotes-label = Footnotes
ChatTranscript--notice-cancelled = Stopped.
ChatTranscript--notice-max-tokens = The response was cut off because it got too long.
ChatTranscript--notice-context-full = The conversation is too long for the model. Start a new chat to continue.
ChatTranscript--notice-tool-limit = Stopped after too many profiler commands. Ask a narrower question, or let it continue.
# A button after an answer of the AI model that was cut off. Clicking it asks
# the model to go on.
ChatTranscript--continue-button = Continue
# The message sent to the AI model, and shown in the chat, when the user clicks
# the button to let an answer that was cut off go on.
ChatTranscript--continue-message = Continue
# A button after the notice that the conversation is too long for the AI
# model. Clicking it starts a new conversation.
ChatTranscript--new-chat-button = New chat
ChatTranscript--notice-refusal = The response was declined.
# Variables:
#   $explanation (String) - The reason given by the AI model. It's often in English, but can be in any language.
ChatTranscript--notice-refusal-with-explanation = The response was declined: { $explanation }

# Variables:
#   $provider (String) - The provider name, such as "Anthropic", or a host name, such as "localhost:11434".
#   $message (String) - The error message from the provider, in English.
ChatError--auth-rejected = { $provider } rejected the API key: { $message }
# Variables:
#   $provider (String) - The provider name, such as "Anthropic", or a host name, such as "localhost:11434".
ChatError--rate-limited = { $provider } is rate limiting requests. Wait a bit and try again.
# Variables:
#   $message (String) - The error message from the provider, in English.
ChatError--permission = This API key is not allowed to use the model: { $message }
# Variables:
#   $provider (String) - The provider name, such as "Anthropic", or a host name, such as "localhost:11434".
#   $message (String) - The network error message, in English.
ChatError--connection-failed = Could not reach { $provider }: { $message }
# OLLAMA_ORIGINS is the name of a setting and must not be translated.
ChatError--connection-local-hint = Check that the server is running and allows requests from this site. For Ollama, set OLLAMA_ORIGINS.
# Variables:
#   $message (String) - The error message, in English.
ChatError--other = Something went wrong: { $message }
# A button after an error of the chat, which sends the failed request again.
ChatError--retry-button = Retry
# A button after an error of the chat about the API key or the model, which
# opens the chat settings to change them.
ChatError--open-settings-button = Open settings

## MetaInfo panel
## These strings are used in the panel containing the meta information about
## the current profile.

MenuButtons--index--profile-info-uploaded-label = Uploaded:
MenuButtons--index--profile-info-uploaded-actions = Delete
MenuButtons--index--metaInfo-subtitle = Profile Information
MenuButtons--metaInfo--symbols = Symbols:
MenuButtons--metaInfo--profile-symbolicated = Profile is symbolicated
MenuButtons--metaInfo--profile-not-symbolicated = Profile is not symbolicated
MenuButtons--metaInfo--resymbolicate-profile = Re-symbolicate profile
MenuButtons--metaInfo--symbolicate-profile = Symbolicate profile
MenuButtons--metaInfo--attempting-resymbolicate = Attempting to re-symbolicate profile
MenuButtons--metaInfo--currently-symbolicating = Currently symbolicating profile
MenuButtons--metaInfo--source-maps = Source maps:
# The trailing ellipsis indicates that clicking the button opens a file picker.
MenuButtons--metaInfo--apply-source-map = Apply source map…
    .title = Load a .map file from disk to symbolicate a minified JavaScript bundle, to recover original function names and source locations.
# Shown when the uploaded map could match more than one source and the user has
# to choose which one it applies to.
MenuButtons--metaInfo--source-map-choose-bundle = Choose which bundle this source map applies to:
# Button to confirm the chosen source and apply the source map to it.
MenuButtons--metaInfo--source-map-apply = Apply
# Button to dismiss the source chooser without symbolicating.
MenuButtons--metaInfo--source-map-cancel = Cancel
# Shown after symbolication finished and original sources were resolved.
# Variable:
#   $filename (String) - The bundle source the source map was applied to.
MenuButtons--metaInfo--source-map-success = Original sources resolved for { $filename }.
# Shown after symbolication finished but no stack positions matched the map.
# Variable:
#   $filename (String) - The bundle source the source map was applied to.
MenuButtons--metaInfo--source-map-no-match = No stack positions in { $filename } matched this source map.
MenuButtons--metaInfo--source-map-error-invalid = The selected file is not a valid source map.
MenuButtons--metaInfo--source-map-error-no-eligible = This profile has no JS bundles with source map URLs.
MenuButtons--metaInfo--source-map-error-failed = Could not apply this source map to the profile.
MenuButtons--metaInfo--cpu-model = CPU model:
MenuButtons--metaInfo--cpu-cores = CPU cores:
MenuButtons--metaInfo--main-memory = Main memory:
MenuButtons--index--show-moreInfo-button = Show more
MenuButtons--index--hide-moreInfo-button = Show less

# This string is used when we have the information about both physical and
# logical CPU cores.
# Variable:
#   $physicalCPUs (Number), $logicalCPUs (Number) - Number of Physical and Logical CPU Cores
MenuButtons--metaInfo--physical-and-logical-cpu =
    { $physicalCPUs ->
        [one] { $physicalCPUs } physical core
       *[other] { $physicalCPUs } physical cores
    }, { $logicalCPUs ->
        [one] { $logicalCPUs } logical core
       *[other] { $logicalCPUs } logical cores
    }

# This string is used when we only have the information about the number of
# physical CPU cores.
# Variable:
#   $physicalCPUs (Number) - Number of Physical CPU Cores
MenuButtons--metaInfo--physical-cpu =
    { $physicalCPUs ->
        [one] { $physicalCPUs } physical core
       *[other] { $physicalCPUs } physical cores
    }

# This string is used when we only have the information only the number of
# logical CPU cores.
# Variable:
#   $logicalCPUs (Number) - Number of logical CPU Cores
MenuButtons--metaInfo--logical-cpu =
    { $logicalCPUs ->
        [one] { $logicalCPUs } logical core
       *[other] { $logicalCPUs } logical cores
    }

MenuButtons--metaInfo--profiling-started = Recording started:
MenuButtons--metaInfo--profiling-session = Recording length:
MenuButtons--metaInfo--main-process-started = Main process started:
MenuButtons--metaInfo--main-process-ended = Main process ended:
MenuButtons--metaInfo--file-name = File name:
MenuButtons--metaInfo--file-size = File size:
MenuButtons--metaInfo--interval = Interval:
MenuButtons--metaInfo--buffer-capacity = Buffer capacity:
MenuButtons--metaInfo--buffer-duration = Buffer duration:

# Buffer Duration in Seconds in Meta Info Panel
# Variable:
#   $configurationDuration (Number) - Configuration Duration in Seconds
MenuButtons--metaInfo--buffer-duration-seconds =
    { $configurationDuration ->
        [one] { $configurationDuration } second
       *[other] { $configurationDuration } seconds
    }

# Adjective refers to the buffer duration
MenuButtons--metaInfo--buffer-duration-unlimited = Unlimited
MenuButtons--metaInfo--application = Application
MenuButtons--metaInfo--name-and-version = Name and version:
# The time between application startup and when the profiler was started
MenuButtons--metaInfo--application-uptime2 = Uptime:
MenuButtons--metaInfo--update-channel = Update channel:
MenuButtons--metaInfo--build-id = Build ID:
MenuButtons--metaInfo--build-type = Build type:
MenuButtons--metaInfo--arguments = Arguments:

## Strings refer to specific types of builds, and should be kept in English.

MenuButtons--metaInfo--build-type-debug = Debug
MenuButtons--metaInfo--build-type-opt = Opt

##

MenuButtons--metaInfo--platform = Platform
MenuButtons--metaInfo--device = Device:

# OS means Operating System. This describes the platform a profile was captured on.
MenuButtons--metaInfo--os = OS:

# ABI means Application Binary Interface. This describes the platform a profile was captured on.
MenuButtons--metaInfo--abi = ABI:
MenuButtons--metaInfo--visual-metrics = Visual metrics
MenuButtons--metaInfo--speed-index = Speed Index:
# “Perceptual” is the name of an index provided by sitespeed.io, and should be kept in English.
MenuButtons--metaInfo--perceptual-speed-index = Perceptual Speed Index:
# “Contentful” is the name of an index provided by sitespeed.io, and should be kept in English.
MenuButtons--metaInfo--contentful-speed-Index = Contentful Speed Index:

MenuButtons--metaInfo-renderRowOfList-label-features = Features:
MenuButtons--metaInfo-renderRowOfList-label-threads-filter = Threads filter:
MenuButtons--metaInfo-renderRowOfList-label-extensions = Extensions:

## Overhead refers to the additional resources used to run the profiler.
## These strings are displayed at the bottom of the "Profile Info" panel.

MenuButtons--metaOverheadStatistics-subtitle = { -profiler-brand-short-name } overhead
MenuButtons--metaOverheadStatistics-mean = Mean
MenuButtons--metaOverheadStatistics-max = Max
MenuButtons--metaOverheadStatistics-min = Min
MenuButtons--metaOverheadStatistics-statkeys-overhead = Overhead
    .title = Time to sample all threads.
MenuButtons--metaOverheadStatistics-statkeys-cleaning = Cleaning
    .title = Time to discard expired data.
MenuButtons--metaOverheadStatistics-statkeys-counter = Counter
    .title = Time to gather all counters.
MenuButtons--metaOverheadStatistics-statkeys-interval = Interval
    .title = Observed interval between two samples.
MenuButtons--metaOverheadStatistics-statkeys-lockings = Lockings
    .title = Time to acquire the lock before sampling.
MenuButtons--metaOverheadStatistics-overhead-duration = Overhead durations:
MenuButtons--metaOverheadStatistics-overhead-percentage = Overhead percentage:
MenuButtons--metaOverheadStatistics-profiled-duration = Profiled duration:

## Publish panel
## These strings are used in the publishing panel.

MenuButtons--publish--renderCheckbox-label-hidden-threads = Include hidden threads
MenuButtons--publish--renderCheckbox-label-include-other-tabs = Include the data from other tabs
MenuButtons--publish--renderCheckbox-label-hidden-time = Include hidden time range
MenuButtons--publish--renderCheckbox-label-include-screenshots = Include screenshots
MenuButtons--publish--renderCheckbox-label-resource = Include resource URLs and paths
MenuButtons--publish--renderCheckbox-label-extension = Include extension information
MenuButtons--publish--renderCheckbox-label-preference = Include preference values
MenuButtons--publish--renderCheckbox-label-private-browsing = Include the data from private browsing windows
MenuButtons--publish--renderCheckbox-label-private-browsing-warning-image =
    .title = This profile contains private browsing data
MenuButtons--publish--renderCheckbox-label-argument-values = Include JavaScript execution tracing function argument values
MenuButtons--publish--renderCheckbox-label-argument-values-warning-image =
    .title = This profile contains function argument values recorded from the page, which may include personal data
MenuButtons--publish--renderCheckbox-label-source-code = Include source code
MenuButtons--publish--share-performance-profile = Share Performance Profile
MenuButtons--publish--reshare-performance-profile = Re-share Performance Profile
MenuButtons--publish--save-performance-profile = Save Performance Profile
MenuButtons--publish--local-profile-description = This profile hasn’t been uploaded and will be lost when you close this tab. To keep it, either save it to your computer or upload it using Share.
MenuButtons--publish--info-description = Upload your profile and make it accessible to anyone with the link.
MenuButtons--publish--download-info-description = Save this profile as a file on your computer.
MenuButtons--publish--info-description-default = By default, your personal data is removed.
MenuButtons--publish--info-description-firefox-nightly2 = This profile is from { -firefox-nightly-brand-name }, so by default most information is included.
MenuButtons--publish--include-additional-data = Include additional data that may be identifiable
MenuButtons--publish--button-upload = Upload
MenuButtons--publish--upload-title = Uploading profile…
MenuButtons--publish--cancel-upload = Cancel Upload
MenuButtons--publish--message-something-went-wrong = Uh oh, something went wrong when uploading the profile.
MenuButtons--publish--message-try-again = Try again
MenuButtons--publish--save = Save
# The arrow button next to the Save button in the save panel. It opens a menu
# with other file formats to save the profile in.
MenuButtons--publish--save-formats-button =
    .title = Save in another format
# A menu item that saves the profile as a gzipped JSON file instead of the
# default format.
MenuButtons--publish--save-as-json = Save as JSON
MenuButtons--publish--compressing = Compressing…
MenuButtons--publish--error-while-compressing = Error while compressing, try unchecking some checkboxes to reduce the profile size.

## Publish panel, "Include source code" option

# The tooltip of the "Include source code" checkbox when it is disabled
# because none of the files can be included.
MenuButtons--publish--source-code-nothing-to-include =
    .title = None of the source files in this profile can be included. Their contents aren’t in the profile, and they can’t be loaded from here.

## Shown above the file tree of the "Include source code" option.

# The heading of a collapsible section below the "Include additional data"
# checkboxes, which holds the options of the "Include source code" checkbox:
# which source files to include, and whether they still have to be loaded.
MenuButtons--publish--source-code-details-heading = Embedded source code

# Shown next to a warning icon in the upload panel, since the uploaded profile
# is public.
MenuButtons--publish--source-code-rights-notice = These files will be public. Only include code you have the right to share.
# Labels a drop-down menu that selects a ready-made set of source files to
# include, like the current file or all files.
MenuButtons--publish--source-code-preset-label = Include:
# The file shown in the source view.
MenuButtons--publish--source-code-preset-current-file = Current file
# The JavaScript files of web pages and extensions that ran on the threads
# selected in the timeline, and the files their source maps produced. Leaves
# out the browser's own code and native code.
MenuButtons--publish--source-code-preset-web-code = Web code from the selected threads
# The files with code that runs on the threads selected in the timeline.
MenuButtons--publish--source-code-preset-selected-threads = Files from the selected threads
MenuButtons--publish--source-code-preset-all-files = All files
# Not something the user can pick. It's shown as the selected option once the
# user has edited the file tree so that it no longer matches any of the others.
MenuButtons--publish--source-code-preset-custom = Custom

## Shown above the file tree of the "Include source code" option, when some
## source files can't be included because one of the "Include additional data"
## options is unchecked. Each is followed by a button that checks that option.

# The files ran on web pages or in extensions, so their code could tell which
# ones, which the unchecked "Include resource URLs and paths" option removes.
# Variables:
#   $fileCount (Number) - Number of source files left out
MenuButtons--publish--source-code-excluded-by-urls =
    { $fileCount ->
        [one] { $fileCount } file from web pages or extensions is left out, since resource URLs aren’t included.
       *[other] { $fileCount } files from web pages or extensions are left out, since resource URLs aren’t included.
    }
# The files belong to extensions, so their code could tell which extensions
# are installed, which the unchecked "Include extension information" option
# removes.
# Variables:
#   $fileCount (Number) - Number of source files left out
MenuButtons--publish--source-code-excluded-by-extension =
    { $fileCount ->
        [one] { $fileCount } extension file is left out, since extension information isn’t included.
       *[other] { $fileCount } extension files are left out, since extension information isn’t included.
    }
# A button that checks the "Include resource URLs and paths" option, so that the
# source files of web pages and extensions can be included.
MenuButtons--publish--source-code-include-urls = Include resource URLs
# A button that checks the "Include extension information" option, so that the
# source files of extensions can be included.
MenuButtons--publish--source-code-include-extension = Include extension information

## Shown in the file tree of the "Include source code" option.

# A badge next to the name of a file, for files that a source map recovered
# from a bundled script. Their contents usually come with the source map, so
# they are often loaded already even though the user never opened them.
MenuButtons--publish--source-code-from-source-map = from source map

## Shown in the size column of the file tree, in place of a size.

# For files whose contents aren’t in the profiler yet. If picked, they are
# loaded from the browser that recorded the profile when sharing.
MenuButtons--publish--source-code-from-browser = From { -firefox-brand-name }
# For files whose contents aren’t in the profiler yet. If picked, they are
# loaded from a symbol server running on the user’s computer when sharing.
MenuButtons--publish--source-code-from-symbol-server = From symbol server
# For directories whose files would be loaded from different places.
MenuButtons--publish--source-code-not-loaded = Not loaded yet
# For files that can't be included while the "Include resource URLs and paths"
# option is unchecked, and for directories with such files.
MenuButtons--publish--source-code-needs-urls = Needs resource URLs
# For files that can't be included while the "Include extension information"
# option is unchecked, and for directories with such files.
MenuButtons--publish--source-code-needs-extension = Needs extension information
# For files that couldn't be loaded during this session.
MenuButtons--publish--source-code-file-load-failed = Couldn’t load
# For files that can't be loaded from here, and for directories where none of
# the files can be.
MenuButtons--publish--source-code-unavailable = Unavailable
    .title = Loading it requires the browser that recorded the profile or a local symbol server.

## The first status line under the file tree of the "Include source code"
## option: how many source files are picked, and how much source code they add
## to the shared profile. Picked files that haven't been loaded yet count as
## files, but their size isn't known until they are loaded.
## Variables:
##   $fileCount (Number) - Number of picked source files
##   $size (String) - Pretty-printed total size of the picked files that have been loaded, e.g. "12 kB"

# When every picked file has been loaded.
MenuButtons--publish--source-code-status =
    { $fileCount ->
        [one] { $fileCount } file, { $size } uncompressed.
       *[other] { $fileCount } files, { $size } uncompressed.
    }
# When some of the picked files haven't been loaded yet.
MenuButtons--publish--source-code-status-at-least =
    { $fileCount ->
        [one] { $fileCount } file, at least { $size } uncompressed.
       *[other] { $fileCount } files, at least { $size } uncompressed.
    }
# When none of the picked files has been loaded yet, so there is no size.
MenuButtons--publish--source-code-status-without-size =
    { $fileCount ->
        [one] { $fileCount } file.
       *[other] { $fileCount } files.
    }
# The tooltip of an info icon at the end of the status line.
# Variables:
#   $unavailableCount (Number) - Number of listed files that can’t be loaded from here
MenuButtons--publish--source-code-left-out-unavailable =
    { $unavailableCount ->
        [one] { $unavailableCount } file can’t be loaded from here. Loading it requires the browser that recorded the profile or a local symbol server.
       *[other] { $unavailableCount } files can’t be loaded from here. Loading them requires the browser that recorded the profile or a local symbol server.
    }

## The second status line under the file tree of the "Include source code"
## option, about the picked source files that haven't been loaded yet. They are
## loaded from the browser that recorded the profile, or from a symbol server
## running on the user’s computer.
## Variables:
##   $fileCount (Number) - Number of picked source files that haven't been loaded yet

# Shown in the upload panel, followed by the "Load now" and "Leave out" buttons.
MenuButtons--publish--source-code-status-to-load =
    { $fileCount ->
        [one] { $fileCount } file will be loaded when you upload.
       *[other] { $fileCount } files will be loaded when you upload.
    }
# Shown in the save panel, followed by the "Load now" and "Leave out" buttons.
MenuButtons--publish--source-code-status-to-load-when-saving =
    { $fileCount ->
        [one] { $fileCount } file will be loaded when you save.
       *[other] { $fileCount } files will be loaded when you save.
    }
# A button that loads the picked files right away instead of when sharing.
MenuButtons--publish--source-code-load-now = Load now
# A button that unchecks the picked files that aren't loaded yet, so that only
# the ones already loaded are included.
MenuButtons--publish--source-code-leave-out = Leave out
# Shown while the picked files are being loaded, followed by a "Cancel" button.
# Also shown in the upload progress while an upload waits for them.
# Variables:
#   $completedCount (Number) - Number of source files loaded so far
#   $totalCount (Number) - Number of source files being loaded
MenuButtons--publish--source-code-loading = Loading source files… ({ $completedCount } of { $totalCount })
# A button that stops loading the picked source files.
MenuButtons--publish--source-code-cancel-load = Cancel

## NetworkSettings
## This is used in the network chart.

NetworkSettings--panel-search =
    .label = Filter Networks:
    .title = Only display network requests that match a certain name

## Timestamp formatting primitive

# This displays a date in a shorter rendering, depending on the proximity of the
# date from the current date. You can look in src/utils/l10n-ftl-functions.js
# for more information.
# This is especially used in the list of published profiles panel.
# There shouldn't need to change this in translations, but having it makes the
# date pass through Fluent to be properly localized.
# The function SHORTDATE is specific to the profiler. It changes the rendering
# depending on the proximity of the date from the current date.
# Variables:
#   $date (Date) - The date to display in a shorter way
NumberFormat--short-date = { SHORTDATE($date) }

## Profile Name Button

ProfileName--edit-profile-name-button =
    .title = Edit the profile name
ProfileName--edit-profile-name-input =
    .title = Edit the profile name
    .aria-label = Profile name

## Profile Delete Button

# This string is used on the tooltip of the published profile links delete button in uploaded recordings page.
# Variables:
#   $smallProfileName (String) - Shortened name for the published Profile.
ProfileDeleteButton--delete-button =
    .label = Delete
    .title = Click here to delete the profile { $smallProfileName }

## Profile Delete Panel
## This panel is displayed when the user clicks on the Profile Delete Button,
## it's a confirmation dialog.

# This string is used when there's an error while deleting a profile. The link
# will show the error message when hovering.
ProfileDeletePanel--delete-error = An error happened while deleting this profile. <a>Hover to know more.</a>

# This is the title of the dialog
# Variables:
#   $profileName (string) - Some string that identifies the profile
ProfileDeletePanel--dialog-title = Delete { $profileName }
ProfileDeletePanel--dialog-confirmation-question =
    Are you sure you want to delete uploaded data for this profile? Links
    that were previously shared will no longer work.
ProfileDeletePanel--dialog-cancel-button =
    .value = Cancel
ProfileDeletePanel--dialog-delete-button =
    .value = Delete
# This is used inside the Delete button after the user has clicked it, as a cheap
# progress indicator.
ProfileDeletePanel--dialog-deleting-button =
    .value = Deleting…

# This message is displayed when a profile has been successfully deleted.
ProfileDeletePanel--message-success = The uploaded data was successfully deleted.

## ProfileFilterNavigator
## This is used at the top of the profile analysis UI.

# This string is used on the top left side of the profile analysis UI as the
# "Full Range" button. In the profiler UI, it's possible to zoom in to a time
# range. This button reverts it back to the full range. It also includes the
# duration of the full range.
# Variables:
#   $fullRangeDuration (String) - The duration of the full profile data.
ProfileFilterNavigator--full-range-with-duration = Full Range ({ $fullRangeDuration })

## Profile Loader Animation

ProfileLoaderAnimation--loading-from-post-message = Importing and processing the profile…
ProfileLoaderAnimation--loading-unpublished = Importing the profile directly from { -firefox-brand-name }…
ProfileLoaderAnimation--loading-from-file = Reading the file and processing the profile…
ProfileLoaderAnimation--loading-local = Not implemented yet.
ProfileLoaderAnimation--loading-public = Downloading and processing the profile…
ProfileLoaderAnimation--loading-from-url = Downloading and processing the profile…
ProfileLoaderAnimation--loading-compare = Reading and processing profiles…
ProfileLoaderAnimation--loading-view-not-found = View not found

## ProfileRootMessage

ProfileRootMessage--title = { -profiler-brand-name }
ProfileRootMessage--additional = Back to home

## Root

Root--error-boundary-message =
    .message = Uh oh, some unknown error happened in profiler.firefox.com.

## ServiceWorkerManager
## This is the component responsible for handling the service worker installation
## and update. It appears at the top of the UI.

ServiceWorkerManager--applying-button = Applying…
ServiceWorkerManager--pending-button = Apply and reload
ServiceWorkerManager--installed-button = Reload the application
ServiceWorkerManager--updated-while-not-ready =
    A new version of the application was applied before this page
    was fully loaded. You might see malfunctions.
ServiceWorkerManager--new-version-is-ready =
    A new version of the application has been downloaded and is ready to use.
ServiceWorkerManager--updating-after-error =
    A new version of the application is being installed. The page will reload automatically when it’s ready.
ServiceWorkerManager--hide-notice-button =
    .title = Hide the reload notice
    .aria-label = Hide the reload notice

## StackSettings
## This is the settings component that is used in Call Tree, Flame Graph and Stack
## Chart panels. It's used to switch between different views of the stack.

StackSettings--implementation-all-frames = All frames
    .title = Do not filter the stack frames
StackSettings--implementation-script = Script
    .title = Show only the stack frames related to script execution
StackSettings--implementation-native2 = Native
    .title = Show only the stack frames for native code

# This label is displayed in the marker chart and marker table panels only.
StackSettings--stack-implementation-label = Filter stacks:

StackSettings--use-data-source-label = Data source:
StackSettings--call-tree-strategy-timing = Timings
    .title = Summarize using sampled stacks of executed code over time
StackSettings--call-tree-strategy-js-allocations = JavaScript Allocations
    .title = Summarize using bytes of JavaScript allocated (no de-allocations)
StackSettings--call-tree-strategy-native-retained-allocations = Retained Memory
    .title = Summarize using bytes of memory that were allocated, and never freed in the current preview selection
StackSettings--call-tree-native-allocations = Allocated Memory
    .title = Summarize using bytes of memory allocated
StackSettings--call-tree-strategy-native-deallocations-memory = Deallocated Memory
    .title = Summarize using bytes of memory deallocated, by the site where the memory was allocated
StackSettings--call-tree-strategy-native-deallocations-sites = Deallocation Sites
    .title = Summarize using bytes of memory deallocated, by the site where the memory was deallocated

StackSettings--invert-call-stack = Invert call stack
    .title = Sort by the time spent in a call node, ignoring its children.
StackSettings--include-idle-samples = Include idle samples
    .title = Uncheck to hide samples whose leaf frame is in the Idle category.
StackSettings--show-user-timing = Show user timing
StackSettings--use-stack-chart-same-widths = Use the same width for each stack

StackSettings--panel-search =
    .label = Filter stacks:
    .title = Only display stacks which contain a function whose name matches this substring

## Tab Bar for the bottom half of the analysis UI.

TabBar--calltree-tab = Call Tree
TabBar--function-list-tab = Function List
TabBar--flame-graph-tab = Flame Graph
TabBar--stack-chart-tab = Stack Chart
TabBar--marker-chart-tab = Marker Chart
TabBar--marker-table-tab = Marker Table
TabBar--network-tab = Network
TabBar--js-tracer-tab = JS Tracer

## TabSelectorMenu
## This component is a context menu that's opened when you click on the root
## range at the top left corner for profiler analysis view. It's used to switch
## between tabs that were captured in the profile.

TabSelectorMenu--all-tabs-and-windows = All tabs and windows

## TrackContextMenu
## This is used as a context menu for timeline to organize the tracks in the
## analysis UI.

TrackContextMenu--only-show-this-process = Only show this process

# This is used as the context menu item to show only the given track.
# Variables:
#   $trackName (String) - Name of the selected track to isolate.
TrackContextMenu--only-show-track = Only show “{ $trackName }”
TrackContextMenu--hide-other-screenshots-tracks = Hide other Screenshots tracks

# This is used as the context menu item to hide the given track.
# Variables:
#   $trackName (String) - Name of the selected track to hide.
TrackContextMenu--hide-track = Hide “{ $trackName }”
TrackContextMenu--show-all-tracks = Show all tracks
TrackContextMenu--show-local-tracks-in-process = Show all tracks in this process

# This is used as the context menu item to hide all tracks of the selected track's type.
# Variables:
#   $type (String) - Name of the type of selected track to hide.
TrackContextMenu--hide-all-tracks-by-selected-track-type = Hide all tracks of type “{ $type }”

# This is used in the tracks context menu as a button to show all the tracks
# that match the search filter.
TrackContextMenu--show-all-matching-tracks = Show all matching tracks

# This is used in the tracks context menu as a button to hide all the tracks
# that match the search filter.
TrackContextMenu--hide-all-matching-tracks = Hide all matching tracks

# This is used in the tracks context menu when the search filter doesn't match
# any track.
# Variables:
#   $searchFilter (String) - The search filter string that user enters.
TrackContextMenu--no-results-found = No results found for “<span>{ $searchFilter }</span>”

# This button appears when hovering a track name and is displayed as an X icon.
TrackNameButton--hide-track =
    .title = Hide track
# This button appears when hovering a global track name and is displayed as an X icon.
TrackNameButton--hide-process =
    .title = Hide process

## TrackMemoryGraph
## This is used to show the memory graph of that process in the timeline part of
## the UI. To learn more about it, visit:
## https://profiler.firefox.com/docs/#/./memory-allocations?id=memory-track

# Variables:
#   $value (String) - the relative memory at this time (e.g. "5MB")
TrackMemoryGraph--relative-memory-at-this-time2 = { $value }
  .label = relative memory at this time

# Variables:
#   $value (String) - the memory range across the graph (e.g. "5MB")
TrackMemoryGraph--memory-range-in-graph2 = { $value }
  .label = memory range in graph

# Variables:
#   $value (String) - count of allocations and deallocations since the previous sample
TrackMemoryGraph--allocations-and-deallocations-since-the-previous-sample2 = { $value }
  .label = allocations and deallocations since the previous sample

## TrackProcessCPUGraph
## This is used to show the CPU usage of a process over time in the timeline.

# Variables:
#   $value (String) - the CPU usage at this sample (e.g. "50%")
TrackProcessCPUGraph--cpu = { $value }
  .label = CPU

## TrackPower
## This is used to show the power used by the CPU and other chips in a computer,
## graphed over time.
## It's not always displayed in the UI, but an example can be found at
## https://share.firefox.dev/3a1fiT7.
## For the strings in this group, the carbon dioxide equivalent is computed from
## the used energy, using the carbon dioxide equivalent for electricity
## consumption. The carbon dioxide equivalent represents the equivalent amount
## of CO₂ to achieve the same level of global warming potential.

# This is used in the tooltip when the power value uses the kilowatt unit.
# Variables:
#   $value (String) - the power value at this location
TrackPower--tooltip-power-kilowatt = { $value } kW
  .label = Power

# This is used in the tooltip when the power value uses the watt unit.
# Variables:
#   $value (String) - the power value at this location
TrackPower--tooltip-power-watt = { $value } W
  .label = Power

# This is used in the tooltip when the instant power value uses the milliwatt unit.
# Variables:
#   $value (String) - the power value at this location
TrackPower--tooltip-power-milliwatt = { $value } mW
  .label = Power

# This is used in the tooltip when the instant power value uses the microwatt unit.
# Variables:
#   $value (String) - the power value at this location
TrackPower--tooltip-power-microwatt = { $value } μW
  .label = Power

# This is used in the tooltip when the power value uses the kilowatt unit.
# Variables:
#   $value (String) - the power value at this location
TrackPower--tooltip-average-power-kilowatt = { $value } kW
  .label = Average power in the current selection

# This is used in the tooltip when the power value uses the watt unit.
# Variables:
#   $value (String) - the power value at this location
TrackPower--tooltip-average-power-watt = { $value } W
  .label = Average power in the current selection

# This is used in the tooltip when the instant power value uses the milliwatt unit.
# Variables:
#   $value (String) - the power value at this location
TrackPower--tooltip-average-power-milliwatt = { $value } mW
  .label = Average power in the current selection

# This is used in the tooltip when the power value uses the microwatt unit.
# Variables:
#   $value (String) - the power value at this location
TrackPower--tooltip-average-power-microwatt = { $value } μW
  .label = Average power in the current selection

# This is used in the tooltip when the energy used in the current range uses the
# kilowatt-hour unit.
# Variables:
#   $value (String) - the energy value for this range
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value (kilograms)
TrackPower--tooltip-energy-carbon-used-in-range-kilowatthour = { $value } kWh ({ $carbonValue } kg CO₂e)
  .label = Energy used in the visible range

# This is used in the tooltip when the energy used in the current range uses the
# watt-hour unit.
# Variables:
#   $value (String) - the energy value for this range
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value (grams)
TrackPower--tooltip-energy-carbon-used-in-range-watthour = { $value } Wh ({ $carbonValue } g CO₂e)
  .label = Energy used in the visible range

# This is used in the tooltip when the energy used in the current range uses the
# milliwatt-hour unit.
# Variables:
#   $value (String) - the energy value for this range
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value (milligrams)
TrackPower--tooltip-energy-carbon-used-in-range-milliwatthour = { $value } mWh ({ $carbonValue } mg CO₂e)
  .label = Energy used in the visible range

# This is used in the tooltip when the energy used in the current range uses the
# microwatt-hour unit.
# Variables:
#   $value (String) - the energy value for this range
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value (milligrams)
TrackPower--tooltip-energy-carbon-used-in-range-microwatthour = { $value } µWh ({ $carbonValue } mg CO₂e)
  .label = Energy used in the visible range

# This is used in the tooltip when the energy used in the current preview
# selection uses the kilowatt-hour unit.
# Variables:
#   $value (String) - the energy value for this range
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value (kilograms)
TrackPower--tooltip-energy-carbon-used-in-preview-kilowatthour = { $value } kWh ({ $carbonValue } kg CO₂e)
  .label = Energy used in the current selection

# This is used in the tooltip when the energy used in the current preview
# selection uses the watt-hour unit.
# Variables:
#   $value (String) - the energy value for this range
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value (grams)
TrackPower--tooltip-energy-carbon-used-in-preview-watthour = { $value } Wh ({ $carbonValue } g CO₂e)
  .label = Energy used in the current selection

# This is used in the tooltip when the energy used in the current preview
# selection uses the milliwatt-hour unit.
# Variables:
#   $value (String) - the energy value for this range
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value (milligrams)
TrackPower--tooltip-energy-carbon-used-in-preview-milliwatthour = { $value } mWh ({ $carbonValue } mg CO₂e)
  .label = Energy used in the current selection

# This is used in the tooltip when the energy used in the current preview
# selection uses the microwatt-hour unit.
# Variables:
#   $value (String) - the energy value for this range
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value (milligrams)
TrackPower--tooltip-energy-carbon-used-in-preview-microwatthour = { $value } µWh ({ $carbonValue } mg CO₂e)
  .label = Energy used in the current selection

## TrackBandwidth
## This is used to show how much data was transfered over time.
## For the strings in this group, the carbon dioxide equivalent is estimated
## from the amount of data transfered.
## The carbon dioxide equivalent represents the equivalent amount
## of CO₂ to achieve the same level of global warming potential.

# This is used in the tooltip of the bandwidth track.
# Variables:
#   $value (String) - the value for the data transfer speed.
#                     Will contain the unit (eg. B, KB, MB)
TrackBandwidthGraph--speed = { $value } per second
  .label = Transfer speed for this sample

# This is used in the tooltip of the bandwidth track.
# Variables:
#   $value (String) - how many read or write operations were performed since the previous sample
TrackBandwidthGraph--read-write-operations-since-the-previous-sample = { $value }
  .label = read/write operations since the previous sample

# This is used in the tooltip of the bandwidth track.
# Variables:
#   $value (String) - the total of transfered data until the hovered time.
#                     Will contain the unit (eg. B, KB, MB)
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value in grams
TrackBandwidthGraph--cumulative-bandwidth-at-this-time = { $value } ({ $carbonValue } g CO₂e)
  .label = Data transferred up to this time

# This is used in the tooltip of the bandwidth track.
# Variables:
#   $value (String) - the total of transfered data during the visible time range.
#                     Will contain the unit (eg. B, KB, MB)
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value in grams
TrackBandwidthGraph--total-bandwidth-in-graph = { $value } ({ $carbonValue } g CO₂e)
  .label = Data transferred in the visible range

# This is used in the tooltip of the bandwidth track when a range is selected.
# Variables:
#   $value (String) - the total of transfered data during the selected time range.
#                     Will contain the unit (eg. B, KB, MB)
#   $carbonValue (string) - the carbon dioxide equivalent (CO₂e) value in grams
TrackBandwidthGraph--total-bandwidth-in-range = { $value } ({ $carbonValue } g CO₂e)
  .label = Data transferred in the current selection

## TrackSearchField
## The component that is used for the search input in the track context menu.

TrackSearchField--search-input =
    .placeholder = Enter filter terms
    .title = Only display tracks that match a certain text

## TransformNavigator
## Navigator for the applied transforms in the Call Tree, Flame Graph, and Stack
## Chart components.
## These messages are displayed above the table / graph once the user selects to
## apply a specific transformation function to a node in the call tree. It's the
## name of the function, followed by the node's name.
## To learn more about them, visit:
## https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=transforms

# Root item in the transform navigator.
# "Complete" is an adjective here, not a verb.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=collapse
# Variables:
#   $item (String) - Name of the current thread. E.g.: Web Content.
TransformNavigator--complete = Complete “{ $item }”

# "Collapse resource" transform.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=collapse
# Variables:
#   $item (String) - Name of the resource that collapsed. E.g.: libxul.so.
TransformNavigator--collapse-resource = Collapse: { $item }

# "Focus subtree" transform.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=focus
# Variables:
#   $item (String) - Name of the function that transform applied to.
TransformNavigator--focus-subtree = Focus Node: { $item }

# "Focus function" transform.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=focus
# Variables:
#   $item (String) - Name of the function that transform applied to.
TransformNavigator--focus-function = Focus: { $item }

# "Focus self" transform.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=focus-on-function-self
# Also see the translation note above CallNodeContextMenu--transform-focus-self.
# Variables:
#   $item (String) - Name of the function that transform applied to.
TransformNavigator--focus-self = Focus Self: { $item }

# "Focus category" transform. The word "Focus" has the meaning of an adjective here.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=focus-category
# Variables:
#   $item (String) - Name of the category that transform applied to.
TransformNavigator--focus-category = Focus category: { $item }

# "Merge call node" transform.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=merge
# Variables:
#   $item (String) - Name of the function that transform applied to.
TransformNavigator--merge-call-node = Merge Node: { $item }

# "Merge function" transform.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=merge
# Variables:
#   $item (String) - Name of the function that transform applied to.
TransformNavigator--merge-function = Merge: { $item }

# "Drop function" transform.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=drop
# Variables:
#   $item (String) - Name of the function that transform applied to.
TransformNavigator--drop-function = Drop: { $item }

# "Collapse recursion" transform.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=collapse
# Variables:
#   $item (String) - Name of the function that transform applied to.
TransformNavigator--collapse-recursion = Collapse recursion: { $item }

# "Collapse direct recursion" transform.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=collapse
# Variables:
#   $item (String) - Name of the function that transform applied to.
TransformNavigator--collapse-direct-recursion-only = Collapse direct recursion only: { $item }

# "Collapse function subtree" transform.
# See: https://profiler.firefox.com/docs/#/./guide-filtering-call-trees?id=collapse
# Variables:
#   $item (String) - Name of the function that transform applied to.
TransformNavigator--collapse-function-subtree = Collapse subtree: { $item }

# "Drop samples outside of markers matching ..." transform.
# Variables:
#   $item (String) - Search filter of the markers that transform will apply to.
TransformNavigator--drop-samples-outside-of-markers-matching = Drop samples outside of markers matching: “{ $item }”

## "Bottom box" - a view which contains the source view and the assembly view,
## at the bottom of the profiler UI
##
## Some of these string IDs still start with SourceView, even though the strings
## are used for both the source view and the assembly view.

# Displayed while a view in the bottom box is waiting for code to load from
# the network.
# Variables:
#   $host (String) - The "host" part of the URL, e.g. hg.mozilla.org
SourceView--loading-url = Waiting for { $host }…

# Displayed while a view in the bottom box is waiting for code to load from
# the browser.
SourceView--loading-browser-connection = Waiting for { -firefox-brand-name }…

# Displayed whenever the source view was not able to get the source code for
# a file.
BottomBox--source-code-not-available-title = Source code not available

# Displayed whenever the source view was not able to get the source code for
# a file.
# Elements:
#   <a>link text</a> - A link to the github issue about supported scenarios.
SourceView--source-not-available-text =
    See <a>issue #3741</a> for supported scenarios and planned improvements.

# Displayed whenever the assembly view was not able to get the assembly code for
# a file.
# Assembly refers to the low-level programming language.
BottomBox--assembly-code-not-available-title = Assembly code not available

# Displayed whenever the assembly view was not able to get the assembly code for
# a file.
# Elements:
#   <a>link text</a> - A link to the github issue about supported scenarios.
BottomBox--assembly-code-not-available-text =
    See <a>issue #4520</a> for supported scenarios and planned improvements.

# The toggle button for making the bottom box fullscreen.
BottomBox--hide-fullscreen =
    .title = Exit fullscreen

# The toggle button for making the bottom box fullscreen.
BottomBox--show-fullscreen =
    .title = Fullscreen

SourceView--close-button =
    .title = Close the source view

# Displayed in the bottom box when the IonGraph view fails to load or render.
# IonGraph is the name of a visualization of the IonMonkey JIT compiler graph and
# shouldn't be translated.
BottomBox--ion-graph-error-boundary-message =
    .message = Uh oh, some unknown error happened while displaying the IonGraph.

## Find bar
## The find bar is opened with Ctrl+F or Cmd+F in the source view and in the
## assembly view.

CodeFindBar--search-field =
    .placeholder = Find
    .aria-label = Find
CodeFindBar--previous-button = Previous
    .title = Find the previous match (Shift+Enter)
CodeFindBar--next-button = Next
    .title = Find the next match (Enter)
# Checkbox label. If checked, only matches with the same uppercase and lowercase
# letters are found.
CodeFindBar--match-case = Match case
# Checkbox label. If checked, the search text is a regular expression.
CodeFindBar--regexp = Regular expression
# Checkbox label. If checked, only matches that are whole words are found.
CodeFindBar--whole-word = Whole words
CodeFindBar--close-button =
    .title = Close the find bar

## Code loading errors
## These are displayed both in the source view and in the assembly view.
## The string IDs here currently all start with SourceView for historical reasons.

# Displayed below SourceView--cannot-obtain-source, if the profiler does not
# know which URL to request source code from.
SourceView--no-known-cors-url =
    There is no known cross-origin-accessible URL for this file.

# Displayed below SourceView--cannot-obtain-source, if there was a network error
# when fetching the source code for a file.
# Variables:
#   $url (String) - The URL which we tried to get the source code from
#   $networkErrorMessage (String) - The raw internal error message that was encountered by the network request, not localized
SourceView--network-error-when-obtaining-source =
    There was a network error when fetching the URL { $url }: { $networkErrorMessage }

# Displayed below SourceView--cannot-obtain-source, if the browser could not
# be queried for source code using the symbolication API.
# Variables:
#   $browserConnectionErrorMessage (String) - The raw internal error message, not localized
SourceView--browser-connection-error-when-obtaining-source =
    Could not query the browser’s symbolication API: { $browserConnectionErrorMessage }

# Displayed below SourceView--cannot-obtain-source, if the browser was queried
# for source code using the symbolication API, and this query returned an error.
# Variables:
#   $apiErrorMessage (String) - The raw internal error message from the API, not localized
SourceView--browser-api-error-when-obtaining-source =
    The browser’s symbolication API returned an error: { $apiErrorMessage }

# Displayed below SourceView--cannot-obtain-source, if a symbol server which is
# running locally was queried for source code using the symbolication API, and
# this query returned an error.
# Variables:
#   $apiErrorMessage (String) - The raw internal error message from the API, not localized
SourceView--local-symbol-server-api-error-when-obtaining-source =
    The local symbol server’s symbolication API returned an error: { $apiErrorMessage }

# Displayed below SourceView--cannot-obtain-source, if the browser was queried
# for source code using the symbolication API, and this query returned a malformed response.
# Variables:
#   $apiErrorMessage (String) - The raw internal error message from the API, not localized
SourceView--browser-api-malformed-response-when-obtaining-source =
    The browser’s symbolication API returned a malformed response: { $apiErrorMessage }

# Displayed below SourceView--cannot-obtain-source, if a symbol server which is
# running locally was queried for source code using the symbolication API, and
# this query returned a malformed response.
# Variables:
#   $apiErrorMessage (String) - The raw internal error message from the API, not localized
SourceView--local-symbol-server-api-malformed-response-when-obtaining-source =
    The local symbol server’s symbolication API returned a malformed response: { $apiErrorMessage }

# Displayed below SourceView--cannot-obtain-source, if a file could not be found in
# an archive file (.tar.gz) which was downloaded from crates.io.
# Variables:
#   $url (String) - The URL from which the "archive" file was downloaded.
#   $pathInArchive (String) - The raw path of the member file which was not found in the archive.
SourceView--not-in-archive-error-when-obtaining-source =
    The file { $pathInArchive } was not found in the archive from { $url }.

# Displayed below SourceView--cannot-obtain-source, if the file format of an
# "archive" file was not recognized. The only supported archive formats at the
# moment are .tar and .tar.gz, because that's what crates.io uses for .crates files.
# Variables:
#   $url (String) - The URL from which the "archive" file was downloaded.
#   $parsingErrorMessage (String) - The raw internal error message during parsing, not localized
SourceView--archive-parsing-error-when-obtaining-source =
    The archive at { $url } could not be parsed: { $parsingErrorMessage }

# Displayed below SourceView--cannot-obtain-source, if a JS file could not be found in
# the browser.
# Variables:
#   $url (String) - The URL of the JS source file.
#   $sourceUuid (number) - The UUID of the JS source file.
#   $errorMessage (String) - The raw internal error message, not localized
SourceView--not-in-browser-error-when-obtaining-js-source =
    The browser was unable to obtain the source file for { $url } with sourceUuid { $sourceUuid }: { $errorMessage }.

## Toggle buttons in the top right corner of the bottom box

# The {} toggle button for pretty-printing the JavaScript code in the source
# view, while the code is shown as it is. Pretty-printing adds line breaks and
# indentation to make minified code easier to read.
SourceView--pretty-print-show-button =
    .title = Pretty print the code

# The {} toggle button for pretty-printing, while the code is pretty-printed.
SourceView--pretty-print-hide-button =
    .title = Show the code without pretty printing

# The toggle button for the assembly view, while the assembly view is hidden.
# Assembly refers to the low-level programming language.
AssemblyView--show-button =
    .title = Show the assembly view

# The toggle button for the assembly view, while the assembly view is shown.
# Assembly refers to the low-level programming language.
AssemblyView--hide-button =
    .title = Hide the assembly view

# The "◀" button above the assembly view.
AssemblyView--prev-button =
    .title = Previous

# The "▶" button above the assembly view.
AssemblyView--next-button =
    .title = Next

# The label showing the current position and total count above the assembly view.
# Variables:
#   $current (Number) - The current position (1-indexed).
#   $total (Number) - The total count.
AssemblyView--position-label = { $current } of { $total }

## UploadedRecordingsHome
## This is the page that displays all the profiles that user has uploaded.
## See: https://profiler.firefox.com/uploaded-recordings/

UploadedRecordingsHome--title = Uploaded Recordings

## ZipFileViewer
## This is shown when a profile is loaded from a zip archive. It lists the
## profiles in the archive, so that the user can choose one to open.

ZipFileViewer--choose-profile = Choose a profile from this archive
# Button shown below an error message. It goes back to the list of profiles
# found in the zip archive, where the user can choose another one.
ZipFileViewer--back-to-profile-list = ← Back to the list of profiles
ZipFileViewer--error-no-archive = Error: No archive file was found.
ZipFileViewer--loading-profile = Loading the profile from the archive…
# Error shown when the file was found in the zip archive, but it couldn't be
# loaded as a profile, for example because it isn't a profile or is damaged.
# Variables:
#   $path (String) - Path of the profile inside the archive, for example "/profile.json".
ZipFileViewer--error-unable-to-load = Unable to load the profile at this path: <path>{ $path }</path>
# Error shown when the URL points to a file inside the zip archive, but the
# archive contains no file at that path.
# Variables:
#   $path (String) - Path of the file inside the archive, for example "/profile.json".
ZipFileViewer--error-file-not-found = No file in the zip matches the following path: <path>{ $path }</path>
