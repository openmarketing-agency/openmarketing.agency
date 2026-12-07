<?php
/**
 * Title: OMA footer
 * Slug: oma-site/footer
 * Categories: footer, oma-site
 * Block Types: core/template-part/footer
 * Inserter: no
 * Description: Footer with the brand, its promise, navigation and copyright.
 *
 * @package oma-site
 */

?>
<!-- wp:group {"align":"full","className":"oma-footer","style":{"spacing":{"padding":{"top":"var:preset|spacing|60","bottom":"var:preset|spacing|50"}}},"backgroundColor":"accent-5","layout":{"type":"constrained"}} -->
<div class="wp-block-group alignfull oma-footer has-accent-5-background-color has-background" style="padding-top:var(--wp--preset--spacing--60);padding-bottom:var(--wp--preset--spacing--50)">
	<!-- wp:group {"align":"wide","style":{"spacing":{"blockGap":"var:preset|spacing|40"}},"layout":{"type":"flex","flexWrap":"wrap","justifyContent":"space-between","verticalAlignment":"top"}} -->
	<div class="wp-block-group alignwide">
		<!-- wp:group {"style":{"spacing":{"blockGap":"var:preset|spacing|20"},"layout":{"selfStretch":"fixed","flexSize":"26rem"}},"layout":{"type":"flex","orientation":"vertical"}} -->
		<div class="wp-block-group">
			<!-- wp:group {"style":{"spacing":{"blockGap":"12px"}},"layout":{"type":"flex","flexWrap":"nowrap"}} -->
			<div class="wp-block-group">
				<!-- wp:site-logo {"width":32,"shouldSyncIcon":false} /-->
				<!-- wp:site-title {"level":0} /-->
			</div>
			<!-- /wp:group -->
			<!-- wp:site-tagline {"textColor":"accent-4","fontSize":"small"} /-->
		</div>
		<!-- /wp:group -->
		<!-- wp:navigation {"overlayMenu":"never","style":{"spacing":{"blockGap":"var:preset|spacing|30"}},"layout":{"type":"flex","justifyContent":"right","flexWrap":"wrap"}} /-->
	</div>
	<!-- /wp:group -->
	<!-- wp:paragraph {"align":"wide","textColor":"accent-4","fontSize":"small","style":{"spacing":{"margin":{"top":"var:preset|spacing|50"}}}} -->
	<p class="alignwide has-accent-4-color has-text-color has-small-font-size" style="margin-top:var(--wp--preset--spacing--50)">&copy; <?php echo esc_html( gmdate( 'Y' ) . ' ' . get_bloginfo( 'name' ) ); ?></p>
	<!-- /wp:paragraph -->
</div>
<!-- /wp:group -->
