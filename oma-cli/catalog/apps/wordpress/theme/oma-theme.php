<?php
/**
 * Builds and applies the OMA Site theme. The setup and apply_brand hooks run it in the wpcli
 * service with `wp eval-file /oma/theme/oma-theme.php <mode>`:
 *
 *   setup [fresh]  Rebuild the installed theme from the catalog and the last applied brand. On a
 *                  site WordPress has just installed, also activate it and set up the landing page.
 *   brand          Rebuild with the brand in /oma/brand, activate it, and apply the brand's name,
 *                  tagline, logo and links.
 *
 * The catalog theme is mounted read-only at /oma/theme and the brand bundle at /oma/brand. The host
 * validates the bundle before writing it; this script checks it again before using any of it.
 *
 * @package oma-site
 */

const OMA_THEME_SLUG   = 'oma-site';
const OMA_THEME_PARENT = 'twentytwentyfive';
const OMA_THEME_SOURCE = '/oma/theme/oma-site';
const OMA_BRAND_DIR    = '/oma/brand';
const OMA_FONT_LIMIT   = 1536 * 1024;
const OMA_IMAGE_LIMIT  = 2048 * 1024;
// Brand roles and the palette slugs they fill. The parent theme's own templates use the same slugs.
const OMA_COLOR_SLUGS = array(
	'base'         => 'base',
	'contrast'     => 'contrast',
	'highlight'    => 'accent-1',
	'primary_tint' => 'accent-2',
	'primary'      => 'accent-3',
	'muted'        => 'accent-4',
	'surface'      => 'accent-5',
	'border'       => 'accent-6',
);
const OMA_FONT_FALLBACKS = array(
	'sans-serif' => 'ui-sans-serif, system-ui, sans-serif',
	'serif'      => 'ui-serif, Georgia, serif',
	'monospace'  => 'ui-monospace, SFMono-Regular, monospace',
);

function oma_theme_fail( $message ) {
	WP_CLI::error( $message );
}

function oma_theme_text( $value, $max, $required = false ) {
	if ( null === $value && ! $required ) {
		return '';
	}
	if ( ! is_string( $value ) || preg_match( '/[\x00-\x1f\x7f]/', $value ) || mb_strlen( $value ) > $max || ( $required && '' === trim( $value ) ) ) {
		oma_theme_fail( 'The brand bundle has an invalid text value.' );
	}
	return trim( $value );
}

function oma_theme_url( $value ) {
	if ( null === $value ) {
		return '';
	}
	$parts = is_string( $value ) && strlen( $value ) <= 2048 ? wp_parse_url( $value ) : false;
	if ( ! $parts || ! in_array( $parts['scheme'] ?? '', array( 'http', 'https' ), true ) || empty( $parts['host'] ) ||
		isset( $parts['user'] ) || isset( $parts['pass'] ) || preg_match( '/[\x00-\x20"\'<>\\\\]/', $value ) ) {
		oma_theme_fail( 'The brand bundle has an invalid link.' );
	}
	return $value;
}

/** A regular file directly inside the brand bundle, never a link. */
function oma_theme_brand_file( $relative, $pattern, $limit ) {
	if ( ! is_string( $relative ) || ! preg_match( $pattern, $relative ) ) {
		oma_theme_fail( 'The brand bundle names an invalid file.' );
	}
	$path = OMA_BRAND_DIR . '/' . $relative;
	if ( is_link( $path ) || ! is_file( $path ) || filesize( $path ) < 1 || filesize( $path ) > $limit ) {
		oma_theme_fail( 'The brand bundle is missing a file it names.' );
	}
	return $path;
}

/** The brand bundle, or null when none has been applied to this deployment. */
function oma_theme_brand() {
	$file = OMA_BRAND_DIR . '/brand.json';
	if ( ! file_exists( $file ) ) {
		return null;
	}
	if ( is_link( $file ) || ! is_file( $file ) || filesize( $file ) > 65536 ) {
		oma_theme_fail( 'The brand bundle is invalid.' );
	}
	try {
		$brand = json_decode( file_get_contents( $file ), true, 16, JSON_THROW_ON_ERROR );
	} catch ( JsonException $error ) {
		oma_theme_fail( 'The brand bundle is not valid JSON.' );
	}
	if ( ! is_array( $brand ) || 1 !== ( $brand['version'] ?? null ) ) {
		oma_theme_fail( 'This brand bundle version is not supported. Update the WordPress app.' );
	}
	$checked = array(
		'name'           => oma_theme_text( $brand['name'] ?? null, 80, true ),
		'tagline'        => oma_theme_text( $brand['tagline'] ?? null, 160 ),
		'summary'        => oma_theme_text( $brand['summary'] ?? null, 400 ),
		'website_url'    => oma_theme_url( $brand['website_url'] ?? null ),
		'newsletter_url' => oma_theme_url( $brand['newsletter_url'] ?? null ),
		'colors'         => array(),
		'fonts'          => array(),
		'logo'           => null,
		'icon'           => null,
	);
	if ( isset( $brand['colors'] ) ) {
		if ( ! is_array( $brand['colors'] ) || array_diff( array_keys( OMA_COLOR_SLUGS ), array_keys( $brand['colors'] ) ) ||
			array_diff( array_keys( $brand['colors'] ), array_keys( OMA_COLOR_SLUGS ) ) ) {
			oma_theme_fail( 'The brand bundle must give every color role.' );
		}
		foreach ( $brand['colors'] as $role => $color ) {
			if ( ! is_string( $color ) || ! preg_match( '/^#[0-9A-Fa-f]{6}$/', $color ) ) {
				oma_theme_fail( 'The brand bundle has an invalid color.' );
			}
			$checked['colors'][ $role ] = strtoupper( $color );
		}
	}
	foreach ( (array) ( $brand['fonts'] ?? array() ) as $role => $font ) {
		if ( ! in_array( $role, array( 'body', 'heading' ), true ) || ! is_array( $font ) ||
			! is_string( $font['name'] ?? null ) || ! preg_match( '/^[A-Za-z0-9][A-Za-z0-9 \-]{0,63}$/', $font['name'] ) ||
			! isset( OMA_FONT_FALLBACKS[ $font['generic'] ?? '' ] ) || ! is_array( $font['faces'] ?? null ) ||
			count( $font['faces'] ) < 1 || count( $font['faces'] ) > 4 ) {
			oma_theme_fail( 'The brand bundle has an invalid font.' );
		}
		$faces = array();
		foreach ( $font['faces'] as $face ) {
			if ( ! is_array( $face ) || ! preg_match( '/^[1-9]00(?: [1-9]00)?$/', $face['weight'] ?? '' ) ||
				! in_array( $face['style'] ?? '', array( 'normal', 'italic' ), true ) ) {
				oma_theme_fail( 'The brand bundle has an invalid font face.' );
			}
			oma_theme_brand_file( 'fonts/' . ( $face['file'] ?? '' ), '#^fonts/[a-z0-9][a-z0-9-]{0,62}\.(?:woff2|woff|ttf|otf)$#', OMA_FONT_LIMIT );
			$faces[] = array( 'file' => $face['file'], 'weight' => $face['weight'], 'style' => $face['style'] );
		}
		$checked['fonts'][ $role ] = array( 'name' => $font['name'], 'generic' => $font['generic'], 'faces' => $faces );
	}
	foreach ( array( 'logo', 'icon' ) as $kind ) {
		if ( isset( $brand[ $kind ] ) ) {
			oma_theme_brand_file( $brand[ $kind ], '#^' . $kind . '\.(?:png|jpg|webp)$#', OMA_IMAGE_LIMIT );
			$checked[ $kind ] = $brand[ $kind ];
		}
	}
	return $checked;
}

function oma_theme_remove_tree( $path ) {
	if ( is_link( $path ) || is_file( $path ) ) {
		unlink( $path );
		return;
	}
	if ( ! is_dir( $path ) ) {
		return;
	}
	foreach ( array_diff( scandir( $path ), array( '.', '..' ) ) as $name ) {
		oma_theme_remove_tree( $path . '/' . $name );
	}
	rmdir( $path );
}

function oma_theme_copy_tree( $from, $to ) {
	if ( ! mkdir( $to, 0755 ) ) {
		oma_theme_fail( 'Could not write the theme.' );
	}
	foreach ( array_diff( scandir( $from ), array( '.', '..' ) ) as $name ) {
		$source = $from . '/' . $name;
		if ( is_link( $source ) ) {
			oma_theme_fail( 'The catalog theme may not contain links.' );
		}
		if ( is_dir( $source ) ) {
			oma_theme_copy_tree( $source, $to . '/' . $name );
		} elseif ( ! copy( $source, $to . '/' . $name ) ) {
			oma_theme_fail( 'Could not write the theme.' );
		}
	}
}

/** Write the theme next to the installed one, then swap it in, so a failed build never leaves half a theme. */
function oma_theme_build( $brand ) {
	if ( ! is_dir( OMA_THEME_SOURCE ) ) {
		oma_theme_fail( 'The catalog theme is missing. Update the WordPress app.' );
	}
	$target = get_theme_root() . '/' . OMA_THEME_SLUG;
	$next   = $target . '.next';
	$prev   = $target . '.prev';
	oma_theme_remove_tree( $next );
	oma_theme_copy_tree( OMA_THEME_SOURCE, $next );
	try {
		$theme = json_decode( file_get_contents( $next . '/theme.json' ), true, 64, JSON_THROW_ON_ERROR );
	} catch ( JsonException $error ) {
		oma_theme_fail( 'The catalog theme.json is invalid.' );
	}
	if ( $brand ) {
		foreach ( $theme['settings']['color']['palette'] as &$entry ) {
			$role = array_search( $entry['slug'], OMA_COLOR_SLUGS, true );
			if ( false !== $role && isset( $brand['colors'][ $role ] ) ) {
				$entry['color'] = $brand['colors'][ $role ];
			}
		}
		unset( $entry );
		if ( $brand['fonts'] ) {
			mkdir( $next . '/assets/fonts/brand', 0755, true );
		}
		foreach ( $theme['settings']['typography']['fontFamilies'] as &$family ) {
			$font = $brand['fonts'][ $family['slug'] ] ?? null;
			if ( ! $font ) {
				continue;
			}
			$family['name']       = $font['name'];
			$family['fontFamily'] = '"' . $font['name'] . '", ' . OMA_FONT_FALLBACKS[ $font['generic'] ];
			$family['fontFace']   = array();
			foreach ( $font['faces'] as $face ) {
				if ( ! copy( OMA_BRAND_DIR . '/fonts/' . $face['file'], $next . '/assets/fonts/brand/' . $face['file'] ) ) {
					oma_theme_fail( 'Could not copy a brand font.' );
				}
				$family['fontFace'][] = array(
					'fontFamily'  => $font['name'],
					'fontStyle'   => $face['style'],
					'fontWeight'  => $face['weight'],
					'fontDisplay' => 'swap',
					'src'         => array( 'file:./assets/fonts/brand/' . $face['file'] ),
				);
			}
		}
		unset( $family );
	}
	file_put_contents( $next . '/theme.json', wp_json_encode( $theme, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE ) . "\n" );
	oma_theme_remove_tree( $prev );
	if ( is_dir( $target ) && ! rename( $target, $prev ) ) {
		oma_theme_fail( 'Could not replace the installed theme.' );
	}
	if ( ! rename( $next, $target ) ) {
		if ( is_dir( $prev ) ) {
			rename( $prev, $target );
		}
		oma_theme_fail( 'Could not install the theme.' );
	}
	oma_theme_remove_tree( $prev );
	wp_clean_themes_cache();
}

function oma_theme_activate() {
	if ( ! wp_get_theme( OMA_THEME_PARENT )->exists() ) {
		oma_theme_fail( 'The Twenty Twenty-Five theme is missing, and OMA Site is built on it. Reinstall it from Appearance → Themes.' );
	}
	if ( get_stylesheet() !== OMA_THEME_SLUG ) {
		switch_theme( OMA_THEME_SLUG );
	}
}

/** The OMA page for this role, published, creating it if it does not exist. */
function oma_theme_page( $role, $title, $order ) {
	$pages = get_posts( array(
		'post_type'   => 'page',
		'post_status' => array( 'publish', 'draft', 'private', 'trash' ),
		'meta_key'    => '_oma_site_page', // phpcs:ignore WordPress.DB.SlowDBQuery
		'meta_value'  => $role, // phpcs:ignore WordPress.DB.SlowDBQuery
		'numberposts' => 1,
		'fields'      => 'ids',
	) );
	if ( $pages ) {
		if ( 'publish' !== get_post_status( $pages[0] ) ) {
			wp_update_post( array( 'ID' => $pages[0], 'post_status' => 'publish' ) );
		}
		return (int) $pages[0];
	}
	$id = wp_insert_post( array(
		'post_type'   => 'page',
		'post_status' => 'publish',
		'post_title'  => $title,
		'menu_order'  => $order,
		'meta_input'  => array( '_oma_site_page' => $role ),
	), true );
	if ( is_wp_error( $id ) ) {
		oma_theme_fail( 'Could not create the ' . $role . ' page.' );
	}
	return (int) $id;
}

/** Show the landing page at the site root and the full blog on its own page. Keeps a static front page the owner chose. */
function oma_theme_landing_pages() {
	if ( 'page' === get_option( 'show_on_front' ) && (int) get_option( 'page_on_front' ) ) {
		return;
	}
	// Navigation lists pages by menu order: Home, then Blog.
	$home = oma_theme_page( 'home', __( 'Home', 'oma-site' ), 1 );
	$blog = oma_theme_page( 'blog', __( 'Blog', 'oma-site' ), 2 );
	update_option( 'page_on_front', $home );
	update_option( 'page_for_posts', $blog );
	update_option( 'show_on_front', 'page' );
}

/** Remove the sample post and page WordPress adds to a new site. */
function oma_theme_remove_samples() {
	foreach ( array( 'hello-world' => 'post', 'sample-page' => 'page' ) as $slug => $type ) {
		$sample = get_page_by_path( $slug, OBJECT, $type );
		if ( $sample && (int) $sample->post_author === 1 ) {
			wp_delete_post( $sample->ID, true );
		}
	}
}

/** Import a brand image once; a later bundle with the same image reuses the attachment. */
function oma_theme_media( $file, $kind ) {
	require_once ABSPATH . 'wp-admin/includes/file.php';
	require_once ABSPATH . 'wp-admin/includes/image.php';
	require_once ABSPATH . 'wp-admin/includes/media.php';
	$path  = OMA_BRAND_DIR . '/' . $file;
	$hash  = hash_file( 'sha256', $path );
	$found = get_posts( array(
		'post_type'   => 'attachment',
		'post_status' => 'inherit',
		'meta_key'    => '_oma_site_media', // phpcs:ignore WordPress.DB.SlowDBQuery
		'meta_value'  => $kind . ':' . $hash, // phpcs:ignore WordPress.DB.SlowDBQuery
		'numberposts' => 1,
		'fields'      => 'ids',
	) );
	if ( $found ) {
		return (int) $found[0];
	}
	$temporary = wp_tempnam( $file );
	if ( ! copy( $path, $temporary ) ) {
		oma_theme_fail( 'Could not read the brand ' . $kind . '.' );
	}
	$name = get_bloginfo( 'name' );
	$id   = media_handle_sideload( array( 'name' => 'brand-' . $file, 'tmp_name' => $temporary ), 0, $name . ' ' . $kind );
	if ( is_wp_error( $id ) ) {
		wp_delete_file( $temporary );
		oma_theme_fail( 'WordPress did not accept the brand ' . $kind . '.' );
	}
	update_post_meta( $id, '_oma_site_media', $kind . ':' . $hash );
	update_post_meta( $id, '_wp_attachment_image_alt', $name );
	return (int) $id;
}

/** Point an image option at the new attachment and delete the one OMA set before it. */
function oma_theme_set_image( $option, $id, $kind ) {
	$previous = (int) get_option( $option );
	update_option( $option, $id );
	if ( $previous && $previous !== $id && str_starts_with( (string) get_post_meta( $previous, '_oma_site_media', true ), $kind . ':' ) ) {
		wp_delete_attachment( $previous, true );
	}
}

function oma_theme_apply_brand( $brand ) {
	update_option( 'blogname', $brand['name'] );
	if ( '' !== $brand['tagline'] ) {
		update_option( 'blogdescription', $brand['tagline'] );
	}
	update_option( 'oma_brand', array(
		'summary'        => $brand['summary'],
		'website_url'    => $brand['website_url'],
		'newsletter_url' => $brand['newsletter_url'],
	) );
	if ( $brand['logo'] ) {
		oma_theme_set_image( 'site_logo', oma_theme_media( $brand['logo'], 'logo' ), 'logo' );
	}
	$icon = $brand['icon'];
	if ( ! $icon && $brand['logo'] ) {
		// A wide wordmark is unreadable as a browser tab icon; only a squarish logo stands in for one.
		$size = getimagesize( OMA_BRAND_DIR . '/' . $brand['logo'] );
		$icon = $size && $size[1] > 0 && $size[0] / $size[1] <= 1.25 ? $brand['logo'] : null;
	}
	if ( $icon ) {
		oma_theme_set_image( 'site_icon', oma_theme_media( $icon, 'icon' ), 'icon' );
	} elseif ( str_starts_with( (string) get_post_meta( (int) get_option( 'site_icon' ), '_oma_site_media', true ), 'icon:' ) ) {
		// The icon OMA set from an earlier brand no longer fits; an icon the owner chose stays.
		oma_theme_set_image( 'site_icon', 0, 'icon' );
	}
}

$oma_theme_mode = $args[0] ?? '';
if ( 'setup' === $oma_theme_mode ) {
	oma_theme_build( oma_theme_brand() );
	if ( 'fresh' === ( $args[1] ?? '' ) ) {
		oma_theme_remove_samples();
		oma_theme_activate();
		oma_theme_landing_pages();
	}
	WP_CLI::success( 'OMA Site theme is up to date.' );
} elseif ( 'brand' === $oma_theme_mode ) {
	$oma_theme_bundle = oma_theme_brand();
	if ( ! $oma_theme_bundle ) {
		oma_theme_fail( 'No brand bundle was supplied.' );
	}
	oma_theme_build( $oma_theme_bundle );
	oma_theme_activate();
	oma_theme_apply_brand( $oma_theme_bundle );
	oma_theme_landing_pages();
	WP_CLI::success( 'Applied the brand design.' );
} else {
	oma_theme_fail( 'Usage: wp eval-file oma-theme.php setup [fresh] | brand' );
}
