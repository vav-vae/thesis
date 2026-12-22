import type { CSSProperties } from "react";
import Image from "next/image";
import { listingImageSrcSet, listingImageUrl } from "@/lib/listing-image";

type SafeImageProps = {
  src: string;
  alt: string;
  fill?: boolean;
  width?: number;
  height?: number;
  sizes?: string;
  className?: string;
  priority?: boolean;
  style?: CSSProperties;
};

export default function SafeImage({
  src,
  alt,
  fill,
  width,
  height,
  sizes,
  className,
  priority,
  style,
}: SafeImageProps) {
  // Remote listing photos may be inaccessible to Next's server-side optimizer.
  // Let the browser load those delivery URLs directly, as it did before.
  const optimized = src.startsWith("/");
  if (optimized) {
    return <Image src={src} alt={alt} fill={fill} width={fill ? undefined : width ?? 800} height={fill ? undefined : height ?? 600} sizes={sizes ?? (fill ? "100vw" : undefined)} className={className} preload={priority} style={style} unoptimized />;
  }
  if (fill) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={listingImageUrl(src, 960)}
        srcSet={listingImageSrcSet(src)}
        sizes={sizes ?? "100vw"}
        alt={alt}
        className={`absolute inset-0 h-full w-full ${className ?? ""}`}
        decoding="async"
        fetchPriority={priority ? "high" : undefined}
        loading={priority ? "eager" : "lazy"}
        style={style}
      />
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={listingImageUrl(src, width ?? 800)}
      srcSet={listingImageSrcSet(src)}
      sizes={sizes ?? `${width ?? 800}px`}
      alt={alt}
      width={width}
      height={height}
      className={className}
      decoding="async"
      fetchPriority={priority ? "high" : undefined}
      loading={priority ? "eager" : "lazy"}
      style={style}
    />
  );
}
