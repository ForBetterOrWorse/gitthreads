# Changelog

## [0.4.0](https://github.com/ForBetterOrWorse/gitthreads/compare/v0.3.0...v0.4.0) (2026-12-10)


### Features

* add the Requested your team's review category ([#16](https://github.com/ForBetterOrWorse/gitthreads/issues/16)) ([0b6b449](https://github.com/ForBetterOrWorse/gitthreads/commit/0b6b449b504fdde0eb5497ce3b3fa19eed87200e))
* allow toggling the visibility of inbox sidebar items ([#24](https://github.com/ForBetterOrWorse/gitthreads/issues/24)) ([acf68a2](https://github.com/ForBetterOrWorse/gitthreads/commit/acf68a2f2881b1f0b1dad645a85b3d80be42ae0c))
* filter lists by type, status, and read state ([#13](https://github.com/ForBetterOrWorse/gitthreads/issues/13)) ([c733b34](https://github.com/ForBetterOrWorse/gitthreads/commit/c733b34504b8f7ebc9e15dd04feb223a378071d2))
* move the pane keys to Cmd or Ctrl with 1 to 3 ([#12](https://github.com/ForBetterOrWorse/gitthreads/issues/12)) ([feabd82](https://github.com/ForBetterOrWorse/gitthreads/commit/feabd822bfd15e345ce23fa35250e2c1d2162519))

## [0.3.0](https://github.com/ForBetterOrWorse/gitthreads/compare/v0.2.0...v0.3.0) (2026-12-06)


### Features

* improve and standardize error handling ([#8](https://github.com/ForBetterOrWorse/gitthreads/issues/8)) ([42e5fda](https://github.com/ForBetterOrWorse/gitthreads/commit/42e5fda1d644387ee845a93691bc4a4ce01c0cec))
* show check status in PR threads ([#7](https://github.com/ForBetterOrWorse/gitthreads/issues/7)) ([cf8b286](https://github.com/ForBetterOrWorse/gitthreads/commit/cf8b286cda683ae1acf891fb8eadac57324a3c0e))
* shows workflow details ([#5](https://github.com/ForBetterOrWorse/gitthreads/issues/5)) ([acc4817](https://github.com/ForBetterOrWorse/gitthreads/commit/acc481740e9cfcfbad0429768a8a40071eb65eac))


### Bug Fixes

* keep done threads as hidden rows ([#6](https://github.com/ForBetterOrWorse/gitthreads/issues/6)) ([fb5c7fd](https://github.com/ForBetterOrWorse/gitthreads/commit/fb5c7fd20610eeb4db5cf8c9e6a82d56c1fe4910))
* load long pull requests and discussions in smaller pages ([04ea8f3](https://github.com/ForBetterOrWorse/gitthreads/commit/04ea8f397056b85143d1b95bd093f217f284b33f))
* optimize API calls ([#11](https://github.com/ForBetterOrWorse/gitthreads/issues/11)) ([04e1784](https://github.com/ForBetterOrWorse/gitthreads/commit/04e17848c3b90aff0928ad31c5a48e38de0d4523))
* register a rate limit wait before the pane paints its error ([459c3eb](https://github.com/ForBetterOrWorse/gitthreads/commit/459c3ebab73eac0deb0f8d36f3c46090a4f5d2e0))
* show token replacement status and prevent self-replacement ([#9](https://github.com/ForBetterOrWorse/gitthreads/issues/9)) ([ff1923d](https://github.com/ForBetterOrWorse/gitthreads/commit/ff1923d97c4d8fc70758a957881bb635a1b6e2e6))

## [0.2.0](https://github.com/ForBetterOrWorse/gitthreads/compare/v0.1.0...v0.2.0) (2026-12-04)


### Features

* about page ([9d63d8e](https://github.com/ForBetterOrWorse/gitthreads/commit/9d63d8ea3786ddc2ab9aa8477fdbb4e299bbdc2d))
* add timeline items ([#3](https://github.com/ForBetterOrWorse/gitthreads/issues/3)) ([c0da81f](https://github.com/ForBetterOrWorse/gitthreads/commit/c0da81fffb900863254e0dad249f28b8d8fe3b31))
* expand an attention item in place ([16e03ec](https://github.com/ForBetterOrWorse/gitthreads/commit/16e03ecef66c1fceea93dd51f8cd18095837a58a))
* guard tokens from reaching the webview ([79c8414](https://github.com/ForBetterOrWorse/gitthreads/commit/79c841414061f117f2086fcb2d9ad1ec7a857a95))
* search the thread list by pull request or issue number ([801dc90](https://github.com/ForBetterOrWorse/gitthreads/commit/801dc9071e3d69484775ba934b449f178f4cfa3a))
* show commits, force-pushes, draft changes, and linked issues in the timeline ([b4774ef](https://github.com/ForBetterOrWorse/gitthreads/commit/b4774ef81955d5632f8763a7886f5f06325c62c4))
* split the thread list into date sections ([5b3f938](https://github.com/ForBetterOrWorse/gitthreads/commit/5b3f9385f65562652f9c723d30ee66a02e121a50))


### Bug Fixes

* add an installation section to the top of release notes ([96f2919](https://github.com/ForBetterOrWorse/gitthreads/commit/96f29194efde8b6a0a3fac55330f642ed44e5dfb))
* keep backticks out of single quotes in release notes script ([7472996](https://github.com/ForBetterOrWorse/gitthreads/commit/7472996aebba8c5c39b8e38911a8cabbeeb79b5a))
* let the mock-mode app run next to the installed app ([57d48ca](https://github.com/ForBetterOrWorse/gitthreads/commit/57d48ca42e2a6c8c4665e6080ac2e83907e63731))
* refine settings layout ([7a0f693](https://github.com/ForBetterOrWorse/gitthreads/commit/7a0f693619cff5a6f82c71409737b7f95e4bc0f9))
* run rust test after lint and webview test ([c628755](https://github.com/ForBetterOrWorse/gitthreads/commit/c6287552548edf33d607ce1d37a87b1e8bac124f))
* show the full org/team name on review requests ([670fbce](https://github.com/ForBetterOrWorse/gitthreads/commit/670fbce05320cf7d14af9fabeac8c9f0226984d4))

## 0.1.0 (2026-12-02)


### Features

* add a quit item to the account menu on windows and linux ([44494ba](https://github.com/ForBetterOrWorse/gitthreads/commit/44494bae4d303977ddf26b4961d8e01f714a284e))
* add a tray icon on windows and linux ([03f842e](https://github.com/ForBetterOrWorse/gitthreads/commit/03f842ed803a627e901eacbda6567461c2d72938))
* download new versions of GitThreads in the background ([f525dba](https://github.com/ForBetterOrWorse/gitthreads/commit/f525dba7f15891a10b46e3abbf868f3c7ca9124b))
* give each account its own webview data folder on windows and linux ([4022820](https://github.com/ForBetterOrWorse/gitthreads/commit/40228208e5d2533415689b8cd81c17edd8846a48))
* show when a new version is ready ([5282a7b](https://github.com/ForBetterOrWorse/gitthreads/commit/5282a7b634ce9989a42c8a7e36e620e5b4f0810c))
* update from the out-of-date screen ([5fb4c6b](https://github.com/ForBetterOrWorse/gitthreads/commit/5fb4c6b114f361134cf699311d060244fb2113cb))


### Bug Fixes

* check out files with LF line endings on Windows ([b0015af](https://github.com/ForBetterOrWorse/gitthreads/commit/b0015af876725fe60986868a1a0ea44828f6c7dc))
* gate unix file permissions so the crate builds on windows ([94ed25e](https://github.com/ForBetterOrWorse/gitthreads/commit/94ed25e92b2482fee8972620084b8432efa3cea9))
* make the content webview follow window resizes on windows and linux ([a1b4e78](https://github.com/ForBetterOrWorse/gitthreads/commit/a1b4e7832a1ef0df4a0e9a8bab3b17c2ffb95e9b))
* ship only the dmg for macOS installs ([7030eda](https://github.com/ForBetterOrWorse/gitthreads/commit/7030eda5b62d4c99f78f6677052e752681c65261))


### Miscellaneous Chores

* release 0.1.0 ([66c522b](https://github.com/ForBetterOrWorse/gitthreads/commit/66c522bbe77442ce75547ecf0103a86af5664aea))
