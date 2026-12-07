<?php
/**
 * Title: Post grid
 * Slug: oma-site/post-grid
 * Categories: query, oma-site
 * Block Types: core/query
 * Inserter: no
 * Description: The current archive's posts as cards, with pagination.
 *
 * @package oma-site
 */

?>
<!-- wp:query {"queryId":2,"query":{"perPage":9,"pages":0,"offset":0,"postType":"post","order":"desc","orderBy":"date","author":"","search":"","exclude":[],"sticky":"","inherit":true},"align":"wide","layout":{"type":"default"}} -->
<div class="wp-block-query alignwide oma-posts">
	<!-- wp:post-template {"style":{"spacing":{"blockGap":"var:preset|spacing|40"}},"layout":{"type":"grid","columnCount":3,"minimumColumnWidth":"18rem"}} -->
	<?php echo oma_site_post_card(); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- static block markup. ?>
	<!-- /wp:post-template -->
	<!-- wp:query-no-results -->
	<!-- wp:paragraph {"textColor":"accent-4"} -->
	<p class="has-accent-4-color has-text-color"><?php esc_html_e( 'Nothing here yet. Check back soon.', 'oma-site' ); ?></p>
	<!-- /wp:paragraph -->
	<!-- /wp:query-no-results -->
	<!-- wp:query-pagination {"paginationArrow":"arrow","style":{"spacing":{"margin":{"top":"var:preset|spacing|60"}}},"layout":{"type":"flex","justifyContent":"space-between"}} -->
	<!-- wp:query-pagination-previous /-->
	<!-- wp:query-pagination-numbers /-->
	<!-- wp:query-pagination-next /-->
	<!-- /wp:query-pagination -->
</div>
<!-- /wp:query -->
