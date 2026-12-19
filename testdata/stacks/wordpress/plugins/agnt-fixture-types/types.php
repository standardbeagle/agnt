<?php
/*
Plugin Name: Agnt Fixture Types
License: GPL-2.0-or-later
*/
defined( 'ABSPATH' ) || exit;

add_action( 'init', function () {
    register_post_type( 'agnt_book', array(
        'label' => 'Agnt Fixture Books', 'public' => true,
        'show_in_rest' => true, 'rest_base' => 'books',
    ) );
    register_post_type( 'agnt_note', array(
        'label' => 'Agnt Fixture Notes', 'public' => true, 'show_in_rest' => false,
    ) );
} );
