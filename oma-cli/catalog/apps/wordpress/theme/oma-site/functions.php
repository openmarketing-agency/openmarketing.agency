<?php
/**
 * OMA Site: a Twenty Twenty-Five child theme that OpenMarketing builds from the brand design system.
 *
 * @package oma-site
 */

/** Load the child stylesheet after the parent's; block themes do not enqueue it themselves. */
function oma_site_enqueue_styles() {
	wp_enqueue_style( 'oma-site', get_stylesheet_uri(), array( 'twentytwentyfive-style' ), wp_get_theme()->get( 'Version' ) );
}
add_action( 'wp_enqueue_scripts', 'oma_site_enqueue_styles' );

/** Brand details OMA saved with the design, each already checked by the host. */
function oma_site_brand( $key ) {
	$brand = get_option( 'oma_brand', array() );
	return is_array( $brand ) && isset( $brand[ $key ] ) && is_string( $brand[ $key ] ) ? $brand[ $key ] : '';
}

/** The page that lists every post, when the site has one. */
function oma_site_posts_url() {
	$page = (int) get_option( 'page_for_posts' );
	return 'page' === get_option( 'show_on_front' ) && $page ? get_permalink( $page ) : '';
}

/** The landing page's call to action: newsletter first, then the brand's own site. */
function oma_site_call_to_action() {
	$newsletter = oma_site_brand( 'newsletter_url' );
	if ( $newsletter ) {
		return array( 'url' => $newsletter, 'label' => __( 'Subscribe to the newsletter', 'oma-site' ) );
	}
	$website = oma_site_brand( 'website_url' );
	if ( $website ) {
		return array( 'url' => $website, 'label' => __( 'Visit our website', 'oma-site' ) );
	}
	return null;
}

/** One post card, shared by the landing page and the post archives. */
function oma_site_post_card() {
	return '<!-- wp:group {"className":"oma-card","style":{"spacing":{"padding":{"top":"10px","bottom":"var:preset|spacing|30","left":"10px","right":"10px"},"blockGap":"var:preset|spacing|30"}},"layout":{"type":"flex","orientation":"vertical","justifyContent":"stretch"}} -->
<div class="wp-block-group oma-card" style="padding-top:10px;padding-right:10px;padding-bottom:var(--wp--preset--spacing--30);padding-left:10px">
<!-- wp:post-featured-image {"isLink":true,"aspectRatio":"16/9"} /-->
<!-- wp:group {"style":{"spacing":{"padding":{"left":"var:preset|spacing|20","right":"var:preset|spacing|20"},"blockGap":"0.6rem"}},"layout":{"type":"flex","orientation":"vertical","justifyContent":"stretch"}} -->
<div class="wp-block-group" style="padding-right:var(--wp--preset--spacing--20);padding-left:var(--wp--preset--spacing--20)">
<!-- wp:post-terms {"term":"category"} /-->
<!-- wp:post-title {"level":3,"isLink":true,"fontSize":"large"} /-->
<!-- wp:post-excerpt {"showMoreOnNewLine":false,"excerptLength":22,"textColor":"accent-4"} /-->
<!-- wp:post-date /-->
</div>
<!-- /wp:group -->
</div>
<!-- /wp:group -->';
}

function oma_site_pattern_category() {
	register_block_pattern_category( 'oma-site', array( 'label' => __( 'OMA Site', 'oma-site' ) ) );
}
add_action( 'init', 'oma_site_pattern_category' );

/** Whether the site logo is a wide wordmark that already spells the site's name. */
function oma_site_logo_is_wordmark() {
	$logo = (int) get_option( 'site_logo' );
	$size = $logo ? wp_get_attachment_image_src( $logo, 'full' ) : false;
	return $size && $size[2] > 0 && $size[1] / $size[2] >= 2.5;
}

/** A wordmark logo stands in for the site title, so the name is not shown twice. */
function oma_site_body_class( $classes ) {
	if ( oma_site_logo_is_wordmark() ) {
		$classes[] = 'oma-has-wordmark';
	}
	return $classes;
}
add_filter( 'body_class', 'oma_site_body_class' );
