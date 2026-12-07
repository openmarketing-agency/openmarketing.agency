<?php
/**
 * Title: Latest posts
 * Slug: oma-site/landing-posts
 * Categories: query, oma-site
 * Inserter: no
 * Description: The six newest posts as cards, with a link to the full blog.
 *
 * @package oma-site
 */

$oma_site_posts_url = oma_site_posts_url();
?>
<!-- wp:group {"tagName":"section","anchor":"latest","align":"full","className":"oma-posts","style":{"spacing":{"padding":{"top":"var:preset|spacing|50","bottom":"var:preset|spacing|70"},"blockGap":"var:preset|spacing|50"}},"layout":{"type":"constrained"}} -->
<section id="latest" class="wp-block-group alignfull oma-posts" style="padding-top:var(--wp--preset--spacing--50);padding-bottom:var(--wp--preset--spacing--70)">
	<!-- wp:group {"align":"wide","layout":{"type":"flex","flexWrap":"wrap","justifyContent":"space-between","verticalAlignment":"bottom"}} -->
	<div class="wp-block-group alignwide">
		<!-- wp:heading {"fontSize":"xx-large"} -->
		<h2 class="wp-block-heading has-xx-large-font-size"><?php esc_html_e( 'Latest stories', 'oma-site' ); ?></h2>
		<!-- /wp:heading -->
		<?php if ( $oma_site_posts_url ) : ?>
		<!-- wp:paragraph {"style":{"typography":{"fontWeight":"600"}}} -->
		<p style="font-weight:600"><a href="<?php echo esc_url( $oma_site_posts_url ); ?>"><?php esc_html_e( 'View all posts', 'oma-site' ); ?> &rarr;</a></p>
		<!-- /wp:paragraph -->
		<?php endif; ?>
	</div>
	<!-- /wp:group -->
	<!-- wp:query {"queryId":1,"query":{"perPage":6,"pages":0,"offset":0,"postType":"post","order":"desc","orderBy":"date","author":"","search":"","exclude":[],"sticky":"","inherit":false},"align":"wide","layout":{"type":"default"}} -->
	<div class="wp-block-query alignwide">
		<!-- wp:post-template {"style":{"spacing":{"blockGap":"var:preset|spacing|40"}},"layout":{"type":"grid","columnCount":3,"minimumColumnWidth":"18rem"}} -->
		<?php echo oma_site_post_card(); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- static block markup. ?>
		<!-- /wp:post-template -->
		<!-- wp:query-no-results -->
		<!-- wp:paragraph {"textColor":"accent-4"} -->
		<p class="has-accent-4-color has-text-color"><?php esc_html_e( 'New stories are on the way. Check back soon.', 'oma-site' ); ?></p>
		<!-- /wp:paragraph -->
		<!-- /wp:query-no-results -->
	</div>
	<!-- /wp:query -->
</section>
<!-- /wp:group -->
