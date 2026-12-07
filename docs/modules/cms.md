# CMS

The content module: static pages, and the banner placement/configuration/image model this file
focuses on.

`docs/catalog.json` is the exhaustive list of this module's tables, routes and events. This file
does not repeat it.

## What this module owns

- **Pages.** A slug-addressed content record with a publish gate - draft pages 404 on the public
  read path exactly like a nonexistent slug, so there is no draft-existence leak.
- **Banner placements.** A placement is a free-form operator key (a page section, a slot name -
  whatever the consuming frontend calls it) with zero or more `bannerConfiguration` rows, each a
  layout plus a set of `bannerImage` rows.
- **Banner image URLs, not banner image bytes.** A `bannerImage` row carries a desktop URL, a
  mobile URL, and an optional link - never a file. This module has no upload endpoint and no
  storage adapter; see "Expected consumer integration" below.
- **Its agent surface.** `cms.banners`, a read tool under `content:update` (the grant the banner
  admin reads assert; `content` has no view action), lists the banner configurations by
  `bannerId` with their layout, image count and locales, whether each is what its placement shows
  now and when its schedule starts. No image URL, link or author. It is served only through the
  MCP kernel (ADR-0042).

## The placement -> configuration -> default model

- A **placement** is nothing more than the string every `bannerConfiguration` for that section
  shares. It has no row of its own - `listBannerPlacements` derives the placement list from the
  distinct `placement` values on `bannerConfiguration`.
- A **configuration** is a named layout (`carousel` | `grid` | `single`) plus the images that go
  with it. An operator can keep several configurations per placement - a seasonal swap, an A/B
  draft - and only one is ever live.
- **Exactly one default (= "live") configuration per placement** is the invariant. It is enforced
  in the database, not in application code: `banner_configuration_default_per_placement_idx` is a
  partial unique index on `placement` `WHERE is_default = true`. `setDefaultConfiguration` clears
  any other default for the placement and sets the new one inside the same transaction, so two
  concurrent "make me the default" calls can never both win - the index rejects the loser.
- Each layout has an image-count bound (`BANNER_IMAGE_COUNT_BOUNDS` in the contract): `single`
  needs exactly 1, `grid` needs exactly 3, `carousel` needs 2-6. `setDefaultConfiguration` checks
  the configuration's slot count (distinct `sortOrder` among its default-locale images) against
  its layout's bounds before promoting it, and refuses with `BannerConfigurationImageCountError`
  carrying the minimum, maximum and actual count. Slot writes reject a new position above the
  configured slot count limit. Replacing an existing position or adding a language override to
  it does not consume another slot.
- A placement can replace a layout's bounds with `PlatformConfig.cms.bannerImageCountBounds`
  (placement -> layout -> `{ min, max }`): the check in `setDefaultConfiguration` and
  `createBannerSchedule` then uses that placement's bounds, and every other placement keeps the
  defaults. `min` is at least 1, `max` at most the layout's own maximum, and `min <= max`;
  anything else fails at boot with the offending path. Every banner configuration the admin
  routes return carries the resolved bounds as `imageCountBounds: { min, max }` (the override
  for its placement and layout, else the layout default), so a client can show how many
  images it needs from the server instead of hard-coding them.
- `createBannerConfiguration` with `reuseExisting: true` returns the placement's existing
  configuration (the default one, else the newest) instead of creating another, as it is and
  whatever its layout, and only inserts - and emits `cms.banner.configuration.created` - when
  the placement has none. A per-placement advisory lock makes that check-and-insert atomic, so
  concurrent first callers get the same configuration. Without the flag every call creates a
  new row. Because a reused configuration comes back with its images, the flag also requires
  `content:update` (what reading them takes) on top of `content:create`. The guarantee holds
  only once every API instance runs a version with the flag: an older instance strips the
  unknown field and creates a row without the lock, which is the behaviour from before the flag.
  During a rolling deploy a caller can therefore still see two configurations for one
  placement, so send the flag only after the rollout completes, or treat a second
  configuration from that window the same way as before the flag.
- Deleting a configuration that is the current default is refused
  (`BannerConfigurationIsDefaultError`) - unset or replace the default first, then delete.

## Scheduling a banner ahead of time

A non-default configuration can carry at most one `bannerSchedule` row - a `[startsAt, endsAt)`
window that makes it the placement's live banner for that window, then automatically reverts to
the standing default, with no admin action at either boundary:

- **`createBannerSchedule`** (`POST /cms/banner-configurations/{id}/schedule`) targets a
  configuration in a placement that already has a default. Scheduling the current default
  returns `DefaultBannerCannotBeScheduledError`. `startsAt` must be in the future;
  `endsAt` must be after `startsAt`; a configuration that already has a schedule refuses a second
  one (`BannerConfigurationHasScheduleError`) - schedule a fresh configuration instead. An
  overlapping window on the same placement is refused with `BannerScheduleOverlapError`, which
  carries the conflicting schedule's own `startsAt`/`endsAt` so the caller can show the collision
  without a second lookup; two schedules that only touch at a boundary
  (`new.startsAt === existing.endsAt`) do not conflict.
- **`updateBannerScheduleEnd`** (`PUT /cms/banner-configurations/{id}/schedule`) edits `endsAt`
  only. Moving `endsAt` to an earlier instant after `startsAt` shortens the window. An end later
  than the current one is rejected, including when a schedule has already expired.
- **The standing default remains in place while a schedule is active or still ahead.** Unsetting
  it is refused until every schedule for the placement has ended, so a scheduled banner always
  has a configuration to revert to. Expired schedules do not prevent unsetting the default.
- **`listBannerSchedulesByPlacement`** (`GET /cms/banner-placements/{placement}/schedules`) lists
  every schedule for a placement, ordered by `startsAt`, each with its configuration's summary.
- **"What's live" is resolved at read time inside `getPublicBanner`**, not by a background job:
  the cache keeps schedule windows and resolved images. Each request selects the current window
  before reading its configuration's cached images, so activation and expiry follow the stored
  timestamps. The admin placement list includes the active scheduled configuration and its live
  slot count when a schedule is running.
- **Deleting a configuration with any attached schedule is refused unconditionally** - queued,
  currently active, or already expired all fail the same way
  (`BannerConfigurationHasScheduleError`). An expired schedule's configuration simply stays around
  as an inert row; there is no cleanup job for this ticket's scope.

## Locales

A `bannerImage` row's `locale` defaults to the sentinel `DEFAULT_LOCALE` ('default'), which is
also the locale every image-count and layout check runs against. A locale override reuses an
existing `sortOrder` slot rather than adding one: `setBannerImage` upserts on
`(bannerConfigurationId, sortOrder, locale)`, so calling it twice for the same key updates the row
in place. The public read (`getPublicBanner`) resolves slots from the default-locale rows, and for
each slot swaps in the requested locale's row when one exists, otherwise falling back to the
default-locale row for that slot - a partially translated configuration still renders completely.
Configuration summaries expose `slotCount` separately from `imageCount`, which includes locale
overrides. To reorder a configuration, send one image ID for every slot in the desired order to
`PUT /cms/banner-configurations/{id}/slot-order`. The update moves all locale variants of each
slot in one transaction and records the changed positions in the audit trail.

## Image URLs and the host allow-list

Core never touches image bytes. `bannerImage.desktopImageUrl` / `mobileImageUrl` are validated
against `PlatformConfig.cms.allowedBannerImageHosts` (mirroring the chat-attachment host
allow-list): `https:` only, and the hostname must equal or be a subdomain of an allowed entry.
A URL that fails validation is rejected with `BannerImageHostNotAllowedError` before it is ever
written - `allowedBannerImageHosts` empty means no banner images can be set at all.

`setBannerImage` also accepts optional `desktopImageSizeBytes` / `mobileImageSizeBytes`, file
size metadata so clients can show it without fetching the file. They are caller-supplied and
display only: core never checks them against the file. Omitting one or sending `null` stores
`null`; both are returned on the admin reads and the public banner read.

## Expected consumer integration

This module is intentionally silent about where images come from. A downstream operator wires:

- **Its own image upload and storage pipeline**, entirely outside this contract - object storage,
  a CDN, a DAM, whatever it already runs. Core has no upload endpoint and never will; that keeps a
  storage vendor out of the contract this repository owns.
- **`PlatformConfig.cms.allowedBannerImageHosts`**, pointed at wherever that pipeline serves
  images from (its CDN hostname, its bucket's public hostname, etc.) - otherwise every
  `setBannerImage` call is rejected.
- **The admin routes** (`listBannerPlacements`, `listBannerConfigurationsByPlacement`,
  `createBannerConfiguration`, `getBannerConfiguration`, `setBannerImage`, `deleteBannerImage`,
  `reorderBannerSlots`,
  `setDefaultBannerConfiguration`, `unsetDefaultBannerConfiguration`, `deleteBannerConfiguration`,
  `createBannerSchedule`, `updateBannerScheduleEnd`, `listBannerSchedulesByPlacement`) from its
  backoffice, to manage configurations, images, and schedules per placement.
- **The public route** (`getPublicBanner`) from its player-facing app, to render the live
  configuration for a placement - `{ placement, layout, slots }`, `null` when nothing is live yet.
- **A storage cleanup subscriber** for the banner mutation events. Their `droppedImageUrls`
  payload field contains URLs that no remaining banner image row referenced when the mutation
  committed. Treat them as cleanup candidates and check current CMS references again immediately
  before deleting an object, because a later mutation can reuse a URL.
