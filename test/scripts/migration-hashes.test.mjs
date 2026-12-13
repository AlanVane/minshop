import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

// .mjs for the same reason as the sibling script tests: tsconfig's `types` is
// pinned to the Cloudflare types, so node builtins have no declarations here.

/**
 * An applied migration is history, not source. Editing one does not change any
 * database that already ran it, so a fresh clone and a live store diverge with
 * nothing to catch it — not the migration gate (it applies to an empty database)
 * and not the build. This pins the sha256 of every migration as it stands, so a
 * rewrite has to be deliberate: delete the entry in the same commit that breaks
 * the schema history, and the diff says why.
 *
 * Known comment-only corrections: 3a9bd59 rewrote COMMENTS in 0025_refunds.sql,
 * and 2026-12-13 corrected the retry claims in 0052/0053 before any remote
 * application. None changed runtime SQL, so the hashes below are the post-edit
 * files. These stay exceptions, not a precedent: the next edit to an applied
 * migration is a new migration.
 *
 * Files that are not listed are NOT an error. A new additive migration should
 * not have to edit this file to merge, so only baselined names are checked.
 */

const MIGRATIONS = new URL('../../migrations/', import.meta.url);

const BASELINE = {
  '0001_init.sql': '3535e10c649eb1be3b456b31f5670cec661cd8a09917cb6cdd0dab54e8022e2a',
  '0002_product_slug.sql': '03d6f2126e4bcfb8512d81037a29a5035f54b610038bac1b9d2e15c26bba0bbf',
  '0003_products_fts.sql': '338a44b25f79add717c79c352d18f9bb67cd9198b5e5f31deacafe1629e5a336',
  '0004_categories.sql': 'e7d8dd88aa8b82585a9b38cd091e6a9d1a5836b1a8c7b5c6323b09ed9196fbc5',
  '0005_order_public_id.sql': '29646a261302aa4c58ac9bfb82706c23cb84b1cfbde410533c41cb82e9601464',
  '0006_discounts.sql': '650cd47e02ee186dadc40f8007f58282078da231afa54a4d85604b15d38c5efa',
  '0007_tax.sql': 'bea980724d05dc4747e95d035277073ffecec50671fde9897cb8d5d87b8658fd',
  '0008_fulfillment.sql': 'd64c91f77e5dc942084873d46f726e5306554cd062da7219372e916d67e13cd1',
  '0009_product_images.sql': 'c2c4ae8ff68b1a270271e59b06cd4e53d19e96df8137b8debe7ece0756942d32',
  '0010_sync_primary_image.sql': '0a5046154f41b42019f23e36121c0159057fbdd09d85bdc3e59dec977d74e993',
  '0011_image_alt.sql': '09bf407b4068c06d459fb21432e81e4e52c8be88439bdbe7a365bdbe49a72684',
  '0012_shipping.sql': 'd59a3d305c7ab2046f1d19956a57389e05acdcb23c1828a6bd6939077f0cc503',
  '0013_refunded_cents.sql': 'ed614fe7ee1b4fbe67b555a3e37dd7a6eac0ecbe8cb195ec212004bf64b5e51a',
  '0014_pending_payments.sql': 'd6232596a52733c09178e5577bba0503a3bd1ec2870aee4e9d3f96ad5c3a56d0',
  '0015_pending_shipping.sql': '56109fc2f83b902c4d85dbce30851ee3a7c436ad81510e3daeeb3a01cf3978a1',
  '0016_payment_method.sql': '9cfaf4efc00475e40f1cd1511b95f791ef373388a02a650a238c15b747ac688f',
  '0017_variants_extras.sql': '075215dd73987a8eafb1fd343a53160cce43723e9ac92e3e3f15751f386893a7',
  '0018_variant_image.sql': 'ea4aba921da01e7e68b9d4ddfeceeaf0a438096f6102e8141e3b03a34d10154d',
  '0019_settings.sql': 'a294930405b513368b30e6332d6be77c38bdf342663707225b046cb7a676df1e',
  '0020_order_settlement_claim.sql': 'b678a713d9ee6ca291c78abf98d31884e71dcc3fd94c1032b9cfa67255d0919c',
  '0021_checkout_reservations.sql': '8a666d39d357337892960c8117c80a24a7ff6d081d1a4b22d5aa3539b299e33b',
  '0022_rename_provider_session.sql': '4b2964fc4211a177fcfcc843f59185a1cac3ca3e540759dd9cb9a438e7968923',
  '0023_query_indexes.sql': 'deaac8b7f076253ba27d4bdec07d8ed1e46a5ba2210c27ab04a77c59c76da144',
  '0024_related_products.sql': 'c45e6b1969d27a793da58b18d842b9074bf986f7036865ca359aa430fe89df02',
  '0025_refunds.sql': 'd51c2c95ae44c3f407df224c19558c2cdf965e9239a94d7e8d7f730f2c99a5d4',
  '0026_pages_media.sql': 'c7173d37fe32e6687d50da31210a21e8f4fdd6ab7f288962912631542d5ec349',
  '0027_page_layout.sql': '657d6b7a0bdac6c69b9af80905e2b12261b8e8df864869b52d4319fd8379c123',
  '0028_nav_menus.sql': '1c730c450a8acab9d3f8ed8557dcbf8cc82ccbc1f6cf77dc6e7e91a4c9f9779c',
  '0029_media_dimensions.sql': '7c146f0f444fb00591743760b68f1dd5a084150f0610210782d03abda95bcbe6',
  '0030_product_weight.sql': '3abbb1e9e24a4eac8b5e05d3a183d6d7268ac1d85f5a06506a316e262584ae9b',
  '0031_shipping_snapshot.sql': 'ace6c6e53a65f47a393f3d8eac0dfe4c4b2f3459a209b9798f0b673dff1e3d3b',
  '0032_order_notifications.sql': '02d61714f34131603587209b5cfdc5cbd8af835850cb6869b17f894029569b10',
  '0033_label_url.sql': 'fdfdd2187a3865a053593e30735ff3da8c8f2c878a0d8e15aaa9e21e7d77dfff',
  '0033_public_ids.sql': '3af69729dd69e2438888c3da2b35938b8290eb0735b5985586a476d09f246f7c',
  '0034_shipping_labels.sql': '02e38834c7d67c5f96184a9860dc8737934249cc3dd4713fd5e44c539ca723fd',
  '0035_delivery_method.sql': '26305bdc0e44a151a5453c7dd4582cca9f94b90b58cb3c8a04f1d4df2b0a816b',
  '0036_backfill_delivery_method.sql': '717cbbf764e6cc007add4772c618b70219e4f9ea020f02ec6afd9adcf2b705cc',
  '0037_label_claim_token.sql': 'c0d6a7300d95c6e5d9ee875f9d11ea0760e5c03eba6e7f2b1df3b387324457dc',
  '0038_shipping_label_attempt_history.sql': '597e3b78c90489094dca10b98543cd538f410aea4a3603cf09861f798aab4727',
  '0039_digital_delivery.sql': 'b3e85cdf747881a7a1cb4da4b4f28e8f31276915a08b9d5719caeb1132f4fe6e',
  '0040_product_customs.sql': '69d023cd9e39b1cef5c6ecd5e3c919b70247337012bbb474937c550eb90fe054',
  '0041_click_drop_order.sql': '4968950dd80f210bb3c96b4b40e4f4c53bf845dc595a8d5a9bf7d39be8376bc5',
  '0042_member_access.sql': '41c34962a500be3574bdf14a847f301bfe6dfbe513695d2c009f3a73991c804c',
  '0043_category_robots_index.sql': '5801ad71f478f1f672013676186b21206029797e6b4796dfe47ec38f41e41d60',
  '0044_product_slug_redirects.sql': '83fe20722a7fd74980226465f38c74e17dffe333c5193b9a44b5cfae465a8080',
  '0045_category_slug_redirects.sql': '50f714ec20c170a0a57165cea5ae123a7100fff86e521b6b067a4153d435d68f',
  '0046_media_trash.sql': '95d15fde85e6196dea26028a1f45ae6c3157407b70a151bce2f8880261118808',
  '0047_order_items_indexes.sql': '4ff2217cb0b1346be8fe4f35fcb2b26cc2fe0e99f2470fe420de158367438bfe',
  '0048_normalize_order_emails.sql': '18c5d85ae1382ba4fa887cdff6ba92c2e4c82c5d8ed46f29eea1343a2c30697e',
  '0049_order_snapshot_issues.sql': '2b68c189a2df76e37b63a0baecb26c4265817c7ecd051d8078761dcbee63f753',
  '0050_query_indexes.sql': 'd52882ce548686fcb70de8df3e6e7a0b157cce01d9f0ac68ab1a5210599a4c9c',
  '0051_customer_login_nonces.sql': '4af1760daed1a0b007ca73864e3f99aa99c27aaf233272b97573dd7374d81f2d',
  '0052_shipments.sql': 'ba7629e8531c04bd2e556e7f7d6b2311259d6afbb908ba468776926882b005f2',
  '0053_shipment_labels.sql': 'a19a1c604a2164469b2d14ab9e2487cddd9bc9f63a5ab2544be01a712d8c48b1',
  '0054_shipment_projection.sql': '50241587a06bf3dc44690490bc38abffb2a4346ad1aa23d2cf9254f8c6b4579d',
  '0055_products_updated_at.sql': '45af0d4f0f7bf285caf0c323893269ab3b5c4c6679ef53ff1e2ca26964c87236',
  '0056_click_drop_sync_dead.sql': '559e38a0b7d7c2831ca92b985f8bd525d1f226e9e0e944f1a995959d080c9dd5',
};

const sha256 = (name) =>
  createHash('sha256')
    .update(readFileSync(new URL(name, MIGRATIONS)))
    .digest('hex');

describe('migration checkout line endings', () => {
  it('normalizes SQL files to LF so the byte hashes are stable on Windows', () => {
    expect(readFileSync('.gitattributes', 'utf8')).toContain(
      'migrations/*.sql text eol=lf',
    );
  });
});

describe('applied migrations are read-only', () => {
  const files = new Set(
    readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')),
  );

  it('has a baseline to check', () => {
    expect(Object.keys(BASELINE).length).toBeGreaterThan(0);
  });

  it.each(Object.entries(BASELINE))(
    '%s is byte-identical to the applied file',
    (name, hash) => {
      expect(files, `${name} is baselined but no longer exists`).toContain(name);
      expect(
        sha256(name),
        `${name} changed after it was applied. Stores that ran it keep the old ` +
          'schema, so a fresh clone now diverges. Add a new numbered migration ' +
          'instead; if the rewrite is deliberate, remove the baseline entry in ' +
          'the same commit and say why.',
      ).toBe(hash);
    },
  );
});
