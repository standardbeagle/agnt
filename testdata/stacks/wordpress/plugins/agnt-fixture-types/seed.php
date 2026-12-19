<?php
// SPDX-License-Identifier: GPL-2.0-or-later
// Invoked once, only on a fresh disposable installation.
defined( 'ABSPATH' ) || exit;
if ( ! post_type_exists( 'agnt_book' ) || get_option( 'agnt_seeded' ) ) {
    throw new RuntimeException( 'Expected a fresh site with Agnt Fixture Types active' );
}
update_option( 'blogname', 'Agnt Fixture' );
update_option( 'blogdescription', 'Lorem ipsum' );
update_option( 'timezone_string', 'UTC' );
wp_delete_post( 1, true ); // Core sample post.
$category = wp_insert_term( 'Agnt Fixture', 'category', array( 'slug' => 'lorem' ) );
if ( is_wp_error( $category ) ) {
    throw new RuntimeException( $category->get_error_message() );
}
foreach ( array(
    101 => array( 'page', 'front' ),
    102 => array( 'page', 'posts' ),
    103 => array( 'post', 'lorem' ),
    104 => array( 'page', 'ipsum' ),
    105 => array( 'page', 'latum' ),
    106 => array( 'agnt_book', 'dolor' ),
    107 => array( 'agnt_note', 'amet' ),
    108 => array( 'post', 'sit' ),
) as $id => list( $type, $slug ) ) {
    $result = wp_insert_post( array(
        'import_id' => $id, 'post_type' => $type, 'post_status' => 'publish',
        'post_author' => 1, 'post_date' => '2020-01-01 12:00:' . ( $id - 90 ),
        'post_name' => $slug, 'post_title' => 'Agnt Fixture ' . ucfirst( $slug ),
        'post_content' => '<!-- wp:html --><p data-agnt-fixture="content">Lorem ipsum</p><!-- /wp:html -->',
        'post_category' => 'post' === $type ? array( $category['term_id'] ) : array(),
    ), true );
    if ( is_wp_error( $result ) || $result !== $id ) {
        throw new RuntimeException( 'Cannot seed ' . $slug );
    }
}
update_post_meta( 105, '_wp_page_template', wp_is_block_theme() ? 'page-wide' : 'templates/full-width.php' );
update_option( 'page_on_front', 101 );
update_option( 'page_for_posts', 102 );
update_option( 'show_on_front', 'page' );
$GLOBALS['wp_rewrite']->set_permalink_structure( '/%postname%/' );
// Flush on the next bootstrap so both CPTs register with permalinks enabled.
update_option( 'agnt_seeded', true );
