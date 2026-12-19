<?php
/**
 * Plugin Name: agnt template provenance
 * Description: Annotate front-end template output for local development.
 * Requires at least: 6.1
 * License: GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/old-licenses/gpl-2.0.html
 */

namespace Agnt\Provenance;

if ( ! defined( 'ABSPATH' ) || ! in_array( wp_get_environment_type(), array( 'development', 'local' ), true ) ) {
	return;
}

function logical_path( $file ) {
	$file = wp_normalize_path( $file );
	foreach ( array(
		'theme:'        => get_stylesheet_directory(),
		'parent-theme:' => get_template_directory(),
		'plugin:'       => WP_PLUGIN_DIR,
		'core:'         => ABSPATH,
	) as $prefix => $dir ) {
		$base = trailingslashit( wp_normalize_path( $dir ) );
		if ( 0 === strpos( $file, $base ) ) {
			return $prefix . substr( $file, strlen( $base ) );
		}
	}
	return '';
}

function marker( $kind, $path ) {
	if ( ! $path ) {
		return '';
	}
	// Encode runs (including odd runs) and preserve logical separators.
	$safe = strtr( rawurlencode( $path ), array( '%3A' => ':', '%2F' => '/' ) );
	$safe = str_replace( '--', '%2D%2D', $safe );
	return '<!-- ' . $kind . ' ' . $safe . ' -->';
}

function wrap( $path, $html ) {
	return marker( 'BEGIN', $path ) . $html . marker( 'END', $path );
}

function part( $html, $block ) {
	if ( 'core/template-part' !== $block['blockName'] || empty( $block['attrs']['slug'] ) ) {
		return $html;
	}
	$slug  = $block['attrs']['slug'];
	$theme = $block['attrs']['theme'] ?? get_stylesheet();
	$part  = get_block_template( $theme . '//' . $slug, 'wp_template_part' );
	if ( ! $part ) {
		return $html;
	}
	if ( ! empty( $part->wp_id ) ) {
		return wrap( 'db:wp_template_part/' . (int) $part->wp_id, $html );
	}
	if ( 'theme' !== $part->source ) {
		return $html;
	}
	$folders = get_block_theme_folders( $theme );
	$file    = get_theme_file_path( $folders['wp_template_part'] . '/' . $slug . '.html' );
	return wrap( logical_path( $file ), $html );
}

function content( $html ) {
	if ( in_the_loop() && is_main_query() && get_the_ID() ) {
		return wrap( 'db:post/' . (int) get_the_ID(), $html );
	}
	return $html;
}

function record_template( $file, $inferred = false ) {
	$path = logical_path( $file );
	if ( $path ) {
		add_action( 'wp_head', static function () use ( $path, $inferred ) {
			if ( 1 === did_action( 'wp_head' ) ) {
				echo marker( 'agnt-template', ( $inferred ? 'inferred:' : '' ) . $path );
			}
		}, 0 );
	}
}

function enable() {
	global $wp_version;
	if ( ( defined( 'REST_REQUEST' ) && REST_REQUEST ) || wp_doing_ajax() || is_feed() || is_embed() || is_robots() || is_favicon() ) {
		return;
	}
	add_action( 'wp_before_load_template', static function ( $file ) {
		echo marker( 'BEGIN', logical_path( $file ) );
	} );
	add_action( 'wp_after_load_template', static function ( $file ) {
		echo marker( 'END', logical_path( $file ) );
	} );
	if ( version_compare( $wp_version, '6.9', '>=' ) ) {
		add_action( 'wp_before_include_template', __NAMESPACE__ . '\record_template' );
	} else {
		add_filter( 'template_include', static function ( $file ) {
			if ( $file ) {
				record_template( $file, true );
			}
			return $file;
		}, PHP_INT_MAX );
	}
	add_filter( 'render_block', __NAMESPACE__ . '\part', PHP_INT_MAX, 2 );
	add_filter( 'the_content', __NAMESPACE__ . '\content', PHP_INT_MAX );
}

add_action( 'template_redirect', __NAMESPACE__ . '\enable' );
