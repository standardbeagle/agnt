// Per-page social cards. Every doc has its own 1200x630 card at
// /img/social/<doc id>.png (scripts/social-cards.mjs makes them, and the
// prebuild check fails the build when one is missing). A doc that sets its own
// front-matter `image` keeps it; pages that are not docs fall back to
// themeConfig.image.
import React, {type ReactNode} from 'react';
import Metadata from '@theme-original/DocItem/Metadata';
import type MetadataType from '@theme/DocItem/Metadata';
import type {WrapperProps} from '@docusaurus/types';
import Head from '@docusaurus/Head';
import {PageMetadata} from '@docusaurus/theme-common';
import {useDoc} from '@docusaurus/plugin-content-docs/client';

type Props = WrapperProps<typeof MetadataType>;

export default function MetadataWrapper(props: Props): ReactNode {
  const {metadata, frontMatter} = useDoc();
  if (frontMatter.image) {
    return <Metadata {...props} />;
  }
  const alt = `${metadata.title} · agnt docs`;
  return (
    <>
      <Metadata {...props} />
      <PageMetadata image={`/img/social/${metadata.id}.png`} />
      <Head>
        <meta property="og:image:alt" content={alt} />
        <meta name="twitter:image:alt" content={alt} />
      </Head>
    </>
  );
}
