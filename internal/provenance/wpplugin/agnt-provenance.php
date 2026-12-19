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
	return '<!-- ' . buffer_id() . ' ' . $kind . ' ' . $safe . ' -->';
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

// Only rewrite comments emitted by this request. Other tools (and posts)
// may use the same BEGIN/END syntax.
function buffer_id() {
	static $id;
	if ( ! isset( $id ) ) {
		$id = bin2hex( random_bytes( 12 ) );
	}
	return $id;
}

// Inside <!-- ... --> in script data, <script> enters double-escaped
// text. The first </script> there only returns to escaped text.
function text_end( $html, $name, $i ) {
	$pattern = '~</' . $name . '(?=[\t\n\f\r />])~i';
	if ( 'script' !== $name ) {
		return preg_match( $pattern, $html, $end, PREG_OFFSET_CAPTURE, $i ) ? $end[0][1] : strlen( $html );
	}
	$level = 0;
	while ( preg_match( '~<!--|-->|</?script(?=[\t\n\f\r />])~i', $html, $match, PREG_OFFSET_CAPTURE, $i ) ) {
		list( $token, $start ) = $match[0];
		$i = $start + strlen( $token );
		if ( '-->' === $token ) {
			$level = 0;
		} elseif ( '<!--' === $token ) {
			$level = max( 1, $level );
		} elseif ( '/' === $token[1] ) {
			if ( $level < 2 ) {
				return $start;
			}
			$level = 1;
		} elseif ( 1 === $level ) {
			$level = 2;
		}
	}
	return strlen( $html );
}

// Yield byte ranges where a comment would become text or part of a tag.
// Scan without our markers so even a marker splitting a delimiter is inert.
function literal_ranges( $html ) {
	$i = 0;
	$n = strlen( $html );
	while ( false !== ( $start = strpos( $html, '<', $i ) ) ) {
		$i = $start + 1;
		if ( '<!--' === substr( $html, $start, 4 ) ) {
			if ( ! preg_match( '/--!?>/', $html, $end, PREG_OFFSET_CAPTURE, $start + 4 ) ) {
				yield array( $start, $n, 'comment' );
				break;
			}
			$i = $end[0][1] + strlen( $end[0][0] );
			yield array( $start, $i, 'comment' );
			continue;
		}
		if ( ! preg_match( '~\G(/?)([a-zA-Z][^\t\n\f\r />]*)~', $html, $tag, 0, $i ) ) {
			continue;
		}
		$i += strlen( $tag[0] );
		// Only quotes immediately following '=' open a quoted value.
		while ( $i < $n && '>' !== $html[ $i ] ) {
			if ( '=' !== $html[ $i++ ] ) {
				continue;
			}
			$i += strspn( $html, " \t\r\n\f", $i );
			$q = $html[ $i ] ?? '';
			if ( '"' === $q || "'" === $q ) {
				$end = strpos( $html, $q, $i + 1 );
				$i = false === $end ? $n : $end + 1;
			} else {
				$i += strcspn( $html, " \t\r\n\f>", $i );
			}
		}
		yield array( $start, $i + 1, 'attribute' );
		if ( $i >= $n ) {
			break;
		}
		++$i;
		$name = strtolower( $tag[2] );
		if ( $tag[1] || ! in_array( $name, array( 'title', 'textarea', 'script', 'style', 'noscript', 'xmp', 'iframe', 'noembed', 'noframes' ), true ) ) {
			continue;
		}
		// RAWTEXT/RCDATA ends only at an appropriate end tag, even inside JS strings.
		$start = $i - 1;
		$i = text_end( $html, $name, $i );
		yield array( $start, $i + 1, $name );
	}
}

function filter_output( $html ) {
	$chunks = preg_split( '/<!-- ' . buffer_id() . ' (.*?) -->/', $html, -1, PREG_SPLIT_DELIM_CAPTURE );
	if ( 1 === count( $chunks ) ) {
		return $html;
	}
	$clean = '';
	$offsets = array();
	foreach ( $chunks as $i => $chunk ) {
		if ( $i % 2 ) {
			$offsets[ $i ] = strlen( $clean );
		} else {
			$clean .= $chunk;
		}
	}
	$ranges = literal_ranges( $clean );
	$open = $notes = array();
	$footer = null;
	foreach ( $offsets as $i => $pos ) {
		while ( $ranges->valid() && $ranges->current()[1] <= $pos ) {
			$ranges->next();
		}
		$range = $ranges->current();
		$context = $range && $range[0] < $pos ? $range[2] : '';
		list( $kind, $path ) = explode( ' ', $chunks[ $i ], 2 );
		$chunks[ $i ] = '<!-- ' . $chunks[ $i ] . ' -->';
		if ( 'footer' === $kind ) {
			if ( ! $context ) {
				$footer = $i;
			}
			$chunks[ $i ] = '';
			continue;
		} elseif ( 'BEGIN' === $kind ) {
			// Decide whether to publish both ends together.
			$open[] = array( $i, $path, $context );
			continue;
		} elseif ( 'END' === $kind ) {
			if ( ! $open || end( $open )[1] !== $path ) {
				$chunks[ $i ] = '';
				$notes[] = '<!-- agnt-skipped ' . $path . ' orphan -->';
				continue;
			}
			list( $begin, , $start_context ) = array_pop( $open );
			$context = $context ?: $start_context;
			if ( $context ) {
				$chunks[ $begin ] = '';
			}
		}
		if ( $context ) {
			$chunks[ $i ] = '';
			$notes[ $path ] = '<!-- agnt-skipped ' . $path . ( 'title' === $context ? '' : ' ' . $context ) . ' -->';
		}
	}
	foreach ( $open as list( $begin, $path ) ) {
		$chunks[ $begin ] = '';
		$notes[] = '<!-- agnt-skipped ' . $path . ' orphan -->';
	}
	// An interrupted template may never reach wp_footer. Document start
	// is safe even when the last byte is inside a tag or raw text.
	$position = $footer ?? 0;
	$chunks[ $position ] = implode( '', $notes ) . $chunks[ $position ];
	return implode( '', $chunks );
}

function enable() {
	global $wp_version;
	if ( ( defined( 'REST_REQUEST' ) && REST_REQUEST ) || wp_doing_ajax() || wp_is_json_request()
		|| is_feed() || is_embed() || is_robots() || is_favicon() || is_trackback() ) {
		return;
	}
	foreach ( headers_list() as $header ) {
		if ( 0 === stripos( $header, 'Content-Type:' ) && ! preg_match( '~^Content-Type:\s*text/html(?:\s*;|$)~i', $header ) ) {
			return;
		}
	}
	// A theme may flush in the middle of a tag. Keep the complete document
	// until WordPress closes output buffers at shutdown.
	ob_start( static function ( $chunk, $phase ) {
		static $html = '';
		if ( ! ( $phase & PHP_OUTPUT_HANDLER_CLEAN ) ) {
			$html .= $chunk;
		}
		return ( $phase & PHP_OUTPUT_HANDLER_FINAL ) ? filter_output( $html ) : '';
	} );
	// Keep a disposable buffer above the filter. A template can take its
	// contents with ob_get_clean() and discard or re-emit them. Either way
	// the remaining markers still pass through the document filter.
	ob_start();
	add_action( 'wp_footer', static function () {
		echo marker( 'footer', 'record' );
	}, PHP_INT_MAX );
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
