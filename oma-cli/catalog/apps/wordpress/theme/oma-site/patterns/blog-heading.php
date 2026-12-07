<?php
/**
 * Title: Blog heading
 * Slug: oma-site/blog-heading
 * Categories: text, oma-site
 * Inserter: no
 * Description: The blog page's title.
 *
 * @package oma-site
 */

$oma_site_posts_page = (int) get_option( 'page_for_posts' );
$oma_site_title      = $oma_site_posts_page ? get_the_title( $oma_site_posts_page ) : __( 'Latest stories', 'oma-site' );
?>
<!-- wp:heading {"level":1,"align":"wide","style":{"spacing":{"margin":{"bottom":"var:preset|spacing|50"}}},"fontSize":"xx-large"} -->
<h1 class="wp-block-heading alignwide has-xx-large-font-size" style="margin-bottom:var(--wp--preset--spacing--50)"><?php echo esc_html( $oma_site_title ); ?></h1>
<!-- /wp:heading -->
