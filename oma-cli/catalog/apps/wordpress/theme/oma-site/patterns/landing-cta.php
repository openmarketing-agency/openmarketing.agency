<?php
/**
 * Title: Call to action
 * Slug: oma-site/landing-cta
 * Categories: call-to-action, oma-site
 * Inserter: no
 * Description: A closing invitation to the brand's newsletter or website. Empty when the brand has neither.
 *
 * @package oma-site
 */

$oma_site_action = oma_site_call_to_action();
if ( ! $oma_site_action ) {
	return;
}
$oma_site_heading = oma_site_brand( 'newsletter_url' )
	? __( 'Get new stories in your inbox', 'oma-site' )
	/* translators: %s: the site name. */
	: sprintf( __( 'See what %s can do for you', 'oma-site' ), get_bloginfo( 'name' ) );
$oma_site_line    = get_bloginfo( 'description' );
?>
<!-- wp:group {"tagName":"section","align":"full","style":{"spacing":{"padding":{"bottom":"var:preset|spacing|70"}}},"layout":{"type":"constrained"}} -->
<section class="wp-block-group alignfull" style="padding-bottom:var(--wp--preset--spacing--70)">
	<!-- wp:group {"align":"wide","className":"oma-cta","backgroundColor":"accent-3","textColor":"base","style":{"spacing":{"padding":{"top":"var:preset|spacing|70","bottom":"var:preset|spacing|70","left":"var:preset|spacing|50","right":"var:preset|spacing|50"},"blockGap":"var:preset|spacing|40"},"elements":{"link":{"color":{"text":"var:preset|color|base"}}}},"layout":{"type":"flex","orientation":"vertical","justifyContent":"center"}} -->
	<div class="wp-block-group alignwide oma-cta has-base-color has-accent-3-background-color has-text-color has-background has-link-color" style="padding-top:var(--wp--preset--spacing--70);padding-right:var(--wp--preset--spacing--50);padding-bottom:var(--wp--preset--spacing--70);padding-left:var(--wp--preset--spacing--50)">
		<!-- wp:heading {"textAlign":"center","fontSize":"xx-large"} -->
		<h2 class="wp-block-heading has-text-align-center has-xx-large-font-size"><?php echo esc_html( $oma_site_heading ); ?></h2>
		<!-- /wp:heading -->
		<?php if ( $oma_site_line ) : ?>
		<!-- wp:paragraph {"align":"center","fontSize":"large"} -->
		<p class="has-text-align-center has-large-font-size"><?php echo esc_html( $oma_site_line ); ?></p>
		<!-- /wp:paragraph -->
		<?php endif; ?>
		<!-- wp:buttons {"layout":{"type":"flex","justifyContent":"center"}} -->
		<div class="wp-block-buttons">
			<!-- wp:button -->
			<div class="wp-block-button"><a class="wp-block-button__link wp-element-button" href="<?php echo esc_url( $oma_site_action['url'] ); ?>"><?php echo esc_html( $oma_site_action['label'] ); ?></a></div>
			<!-- /wp:button -->
		</div>
		<!-- /wp:buttons -->
	</div>
	<!-- /wp:group -->
</section>
<!-- /wp:group -->
