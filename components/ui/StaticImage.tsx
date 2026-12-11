import { Image, type ImageProps } from "expo-image";

export type StaticImageProps = ImageProps;

export function StaticImage(props: StaticImageProps) {
  return <Image {...props} />;
}
