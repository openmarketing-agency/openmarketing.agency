<?php
/**
 * Title: Landing hero
 * Slug: oma-site/landing-hero
 * Categories: banner, oma-site
 * Inserter: no
 * Description: The landing page's opening: the brand's promise, what it does, and where to go next.
 *
 * @package oma-site
 */

$oma_site_name     = get_bloginfo( 'name' );
$oma_site_headline = get_bloginfo( 'description' );
$oma_site_summary  = oma_site_brand( 'summary' );
$oma_site_website  = oma_site_brand( 'website_url' );
?>
<!-- wp:group {"tagName":"section","align":"full","className":"oma-hero","style":{"spacing":{"padding":{"top":"var:preset|spacing|80","bottom":"var:preset|spacing|60"}}},"layout":{"type":"constrained"}} -->
<section class="wp-block-group alignfull oma-hero" style="padding-top:var(--wp--preset--spacing--80);padding-bottom:var(--wp--preset--spacing--60)">
	<!-- wp:group {"align":"wide","style":{"spacing":{"blockGap":"var:preset|spacing|40"}},"layout":{"type":"flex","orientation":"vertical","justifyContent":"left"}} -->
	<div class="wp-block-group alignwide">
		<?php if ( $oma_site_headline ) : ?>
		<!-- wp:paragraph {"className":"oma-eyebrow","fontSize":"small"} -->
		<p class="oma-eyebrow has-small-font-size"><?php echo esc_html( $oma_site_name ); ?></p>
		<!-- /wp:paragraph -->
		<?php endif; ?>
		<!-- wp:heading {"level":1,"fontSize":"display"} -->
		<h1 class="wp-block-heading has-display-font-size"><?php echo esc_html( $oma_site_headline ? $oma_site_headline : $oma_site_name ); ?></h1>
		<!-- /wp:heading -->
		<?php if ( $oma_site_summary ) : ?>
		<!-- wp:paragraph {"className":"oma-hero-summary","textColor":"accent-4","fontSize":"large"} -->
		<p class="oma-hero-summary has-accent-4-color has-text-color has-large-font-size"><?php echo esc_html( $oma_site_summary ); ?></p>
		<!-- /wp:paragraph -->
		<?php endif; ?>
		<!-- wp:buttons {"style":{"spacing":{"margin":{"top":"var:preset|spacing|20"}}}} -->
		<div class="wp-block-buttons" style="margin-top:var(--wp--preset--spacing--20)">
			<!-- wp:button -->
			<div class="wp-block-button"><a class="wp-block-button__link wp-element-button" href="#latest"><?php esc_html_e( 'Read the latest', 'oma-site' ); ?></a></div>
			<!-- /wp:button -->
			<?php if ( $oma_site_website ) : ?>
			<!-- wp:button {"className":"is-style-outline"} -->
			<div class="wp-block-button is-style-outline"><a class="wp-block-button__link wp-element-button" href="<?php echo esc_url( $oma_site_website ); ?>"><?php esc_html_e( 'Visit our website', 'oma-site' ); ?></a></div>
			<!-- /wp:button -->
			<?php endif; ?>
		</div>
		<!-- /wp:buttons -->
	</div>
	<!-- /wp:group -->
</section>
<!-- /wp:group -->
