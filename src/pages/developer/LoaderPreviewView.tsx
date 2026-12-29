import { Loading } from "@/components/layout/Loading";
import { Navigation } from "@/components/layout/Navigation";
import { ThinContainer } from "@/components/layout/ThinContainer";
import { Title } from "@/components/text/Title";

export default function LoaderPreviewView() {
  return (
    <div className="py-48">
      <Navigation />
      <ThinContainer classNames="flex flex-col items-center space-y-10">
        <Title>Loader preview</Title>
        <Loading />
        <Loading text="Loading..." />
        <div className="flex items-end space-x-6">
          <Loading progress={0} />
          <Loading progress={0.5} />
          <Loading progress={1} />
        </div>
      </ThinContainer>
    </div>
  );
}
