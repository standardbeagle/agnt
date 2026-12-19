<?php
// SPDX-License-Identifier: GPL-2.0-or-later
// Keep the footer bytes identical, but exercise a Site Editor override.
defined( 'ABSPATH' ) || exit;
if ( wp_is_block_theme() ) {
    // Save as the disposable site's administrator. An anonymous save
    // strips the fixture's script from the HTML block.
    wp_set_current_user( 1 );
    if ( ! current_user_can( 'unfiltered_html' ) ) {
        throw new RuntimeException( 'Fixture administrator cannot save the footer HTML' );
    }
    $id = wp_insert_post( array(
        'import_id' => 901,
        'post_type' => 'wp_template_part',
        'post_status' => 'publish',
        'post_name' => 'footer',
        'post_title' => 'Agnt Fixture Footer',
        'post_content' => wp_slash( file_get_contents( get_theme_file_path( 'parts/footer.html' ) ) ),
    ), true );
    if ( 901 !== $id || is_wp_error( wp_set_object_terms( $id, get_stylesheet(), 'wp_theme' ) ) ) {
        throw new RuntimeException( 'Cannot seed the Site Editor footer' );
    }
}
